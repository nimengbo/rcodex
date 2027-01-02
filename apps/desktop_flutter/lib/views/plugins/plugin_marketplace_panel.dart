/// 1:1 复刻 Console `PluginMarketplacePanel`：
/// 搜索/市场源筛选/分类胶囊/管理市场源弹窗（512px）/缓存降级条/2 列目录栅格/右侧 400px 详情抽屉。
library;

import 'dart:async';

import 'package:flutter/material.dart';

import 'package:rcodex_protocol/models/user_plugin.dart';
import 'package:rcodex_ui_kit/rcodex_ui_kit.dart';

import '../../gateway/desktop_data.dart';
import '../desktop_view_parts.dart';
import 'plugin_helpers.dart';

const List<({String id, String label})> _marketCategories = [
  (id: 'all', label: '全部'),
  (id: 'file-viewer', label: '文件预览'),
  (id: 'workflow', label: '协作效率'),
  (id: 'notify', label: '消息通知'),
  (id: 'developer', label: '研发工具'),
];

/// 插件市场 Tab 主面板。
final class DesktopPluginMarketplacePanel extends StatelessWidget {
  const DesktopPluginMarketplacePanel({
    super.key,
    required this.sources,
    required this.catalog,
    required this.installedPlugins,
    required this.searchController,
    required this.marketFilter,
    required this.categoryFilter,
    required this.busyPluginId,
    required this.retryingSync,
    required this.onSearchChanged,
    required this.onMarketFilterChanged,
    required this.onCategoryFilterChanged,
    required this.onRetrySync,
    required this.onOpenManageSources,
    required this.onInspectDetail,
    required this.onInstallOrUpdate,
    required this.onSwitchToInstalled,
  });

  final List<PluginMarketplaceSourceModel> sources;
  final List<PluginCatalogItemModel> catalog;
  final List<UserPluginModel> installedPlugins;
  final TextEditingController searchController;
  final String marketFilter;
  final String categoryFilter;
  final String? busyPluginId;
  final bool retryingSync;
  final ValueChanged<String> onSearchChanged;
  final ValueChanged<String> onMarketFilterChanged;
  final ValueChanged<String> onCategoryFilterChanged;
  final VoidCallback onRetrySync;
  final VoidCallback onOpenManageSources;
  final ValueChanged<PluginCatalogItemModel> onInspectDetail;
  final ValueChanged<PluginCatalogItemModel> onInstallOrUpdate;
  final ValueChanged<String> onSwitchToInstalled;

  @override
  Widget build(BuildContext context) {
    final tokens = RcodexDesktopTokens.of(context);
    final warning = tokens.semantic(DesktopTone.warning);
    final installedById = {for (final p in installedPlugins) p.id: p};
    final q = searchController.text.trim().toLowerCase();
    final filtered = catalog
        .where((item) {
          if (marketFilter != 'all' && item.marketId != marketFilter) {
            return false;
          }
          if (categoryFilter != 'all' && item.category != categoryFilter) {
            return false;
          }
          if (q.isEmpty) return true;
          final haystack = [
            item.name,
            item.description,
            item.author ?? '',
            ...item.capabilities,
          ].join(' ').toLowerCase();
          return haystack.contains(q);
        })
        .toList(growable: false);

    final hasStale = sources.any((s) => s.stale);

    return Column(
      crossAxisAlignment: CrossAxisAlignment.stretch,
      children: [
        Wrap(
          spacing: 10,
          runSpacing: 8,
          alignment: WrapAlignment.spaceBetween,
          crossAxisAlignment: WrapCrossAlignment.center,
          children: [
            Wrap(
              spacing: 8,
              runSpacing: 8,
              crossAxisAlignment: WrapCrossAlignment.center,
              children: [
                DesktopSearchInput(
                  controller: searchController,
                  width: 224,
                  hintText: '搜索插件名称、作者或能力…',
                  onChanged: onSearchChanged,
                ),
                PopupMenuButton<String>(
                  initialValue: marketFilter,
                  onSelected: onMarketFilterChanged,
                  itemBuilder: (_) => [
                    const PopupMenuItem(value: 'all', child: Text('全部市场源')),
                    for (final s in sources)
                      PopupMenuItem(value: s.id, child: Text(s.name)),
                  ],
                  child: Container(
                    height: 34,
                    padding: const EdgeInsets.symmetric(horizontal: 10),
                    decoration: BoxDecoration(
                      color: tokens.card,
                      borderRadius: BorderRadius.circular(DesktopRadius.md),
                    ),
                    child: Row(
                      mainAxisSize: MainAxisSize.min,
                      children: [
                        Text(
                          marketFilter == 'all'
                              ? '全部市场源'
                              : (sources
                                        .where((s) => s.id == marketFilter)
                                        .firstOrNull
                                        ?.name ??
                                    marketFilter),
                          style: DesktopType.caption,
                        ),
                        const SizedBox(width: 6),
                        const DesktopIcon(DesktopGlyph.chevronDown, size: 13),
                      ],
                    ),
                  ),
                ),
                Wrap(
                  spacing: 4,
                  runSpacing: 4,
                  children: [
                    for (final cat in _marketCategories)
                      DesktopButton(
                        height: 26,
                        selected: categoryFilter == cat.id,
                        kind: categoryFilter == cat.id
                            ? DesktopButtonKind.primary
                            : DesktopButtonKind.secondary,
                        padding: const EdgeInsets.symmetric(horizontal: 9),
                        onPressed: () => onCategoryFilterChanged(cat.id),
                        child: Text(cat.label, style: DesktopType.micro),
                      ),
                  ],
                ),
              ],
            ),
            DesktopButton(
              kind: DesktopButtonKind.secondary,
              height: 30,
              onPressed: onOpenManageSources,
              child: const Row(
                mainAxisSize: MainAxisSize.min,
                children: [
                  DesktopIcon(DesktopGlyph.sliders, size: 13),
                  SizedBox(width: 5),
                  Text('管理市场源'),
                ],
              ),
            ),
          ],
        ),
        if (hasStale) ...[
          const SizedBox(height: 12),
          Container(
            padding: const EdgeInsets.symmetric(horizontal: 12, vertical: 8),
            decoration: BoxDecoration(
              color: warning.soft,
              borderRadius: BorderRadius.circular(DesktopRadius.md),
              border: Border.all(color: warning.border),
            ),
            child: Row(
              children: [
                DesktopIcon(
                  DesktopGlyph.alertTriangle,
                  size: 14,
                  color: warning.foreground,
                ),
                const SizedBox(width: 8),
                Expanded(
                  child: Text(
                    '部分市场同步失败，当前展示缓存列表',
                    style: DesktopType.caption.copyWith(
                      color: warning.foreground,
                    ),
                  ),
                ),
                DesktopButton(
                  kind: DesktopButtonKind.secondary,
                  height: 24,
                  onPressed: retryingSync ? null : onRetrySync,
                  child: Text(retryingSync ? '同步中…' : '重试同步'),
                ),
              ],
            ),
          ),
        ],
        const SizedBox(height: 16),
        if (filtered.isEmpty)
          Padding(
            padding: const EdgeInsets.symmetric(vertical: 40),
            child: DesktopEmpty(
              '暂无匹配的社区插件',
              detail: q.isNotEmpty || categoryFilter != 'all'
                  ? '请尝试更换筛选条件，或前往「管理市场源」刷新索引。'
                  : '可通过「管理市场源」接入社区或团队内部插件仓库索引。',
              action: DesktopButton(
                kind: DesktopButtonKind.secondary,
                onPressed: onOpenManageSources,
                child: const Text('管理市场源'),
              ),
            ),
          )
        else
          LayoutBuilder(
            builder: (context, constraints) {
              final cols = constraints.maxWidth >= 680 ? 2 : 1;
              const gap = 12.0;
              final itemWidth =
                  (constraints.maxWidth - (cols - 1) * gap) / cols;
              return Wrap(
                spacing: gap,
                runSpacing: gap,
                children: [
                  for (final item in filtered)
                    SizedBox(
                      width: itemWidth,
                      child: _CatalogCard(
                        item: item,
                        installed: installedById[item.id],
                        busy: busyPluginId == item.id,
                        onInspect: () => onInspectDetail(item),
                        onInstallOrUpdate: () => onInstallOrUpdate(item),
                        onSwitchToInstalled: () => onSwitchToInstalled(item.id),
                      ),
                    ),
                ],
              );
            },
          ),
      ],
    );
  }
}

final class _CatalogCard extends StatelessWidget {
  const _CatalogCard({
    required this.item,
    required this.installed,
    required this.busy,
    required this.onInspect,
    required this.onInstallOrUpdate,
    required this.onSwitchToInstalled,
  });

  final PluginCatalogItemModel item;
  final UserPluginModel? installed;
  final bool busy;
  final VoidCallback onInspect;
  final VoidCallback onInstallOrUpdate;
  final VoidCallback onSwitchToInstalled;

  @override
  Widget build(BuildContext context) {
    final tokens = RcodexDesktopTokens.of(context);
    final hasUpdate =
        installed != null &&
        (item.hasUpdate ||
            (installed!.version != null && installed!.version != item.version));
    final incompatible = !item.compatible;
    final isVerified = item.trustTier == 'verified' || item.verified;

    return DesktopCard(
      padding: const EdgeInsets.all(14),
      child: Column(
        crossAxisAlignment: CrossAxisAlignment.stretch,
        children: [
          Row(
            crossAxisAlignment: CrossAxisAlignment.start,
            children: [
              Expanded(
                child: Column(
                  crossAxisAlignment: CrossAxisAlignment.start,
                  children: [
                    Wrap(
                      spacing: 6,
                      runSpacing: 4,
                      crossAxisAlignment: WrapCrossAlignment.center,
                      children: [
                        InkWell(
                          onTap: onInspect,
                          child: Text(
                            item.name,
                            style: DesktopType.body.copyWith(
                              fontSize: 13.5,
                              fontWeight: FontWeight.w600,
                            ),
                          ),
                        ),
                        Text(
                          'v${item.version}',
                          style: DesktopType.code.copyWith(
                            fontSize: 11,
                            color: tokens.textMuted,
                          ),
                        ),
                        DesktopBadge(
                          isVerified ? '官方认证' : '社区',
                          tone: isVerified
                              ? DesktopTone.success
                              : DesktopTone.warning,
                        ),
                        if (incompatible)
                          const DesktopBadge('需升级版本', tone: DesktopTone.danger),
                      ],
                    ),
                    if ((item.author ?? '').isNotEmpty ||
                        (item.marketName ?? '').isNotEmpty)
                      Padding(
                        padding: const EdgeInsets.only(top: 2),
                        child: Text(
                          [
                            if ((item.author ?? '').isNotEmpty) item.author!,
                            if ((item.marketName ?? '').isNotEmpty)
                              item.marketName!,
                          ].join(' · '),
                          style: DesktopType.micro.copyWith(
                            color: tokens.textMuted,
                          ),
                        ),
                      ),
                  ],
                ),
              ),
              const SizedBox(width: 8),
              if (installed != null)
                hasUpdate
                    ? DesktopButton(
                        kind: DesktopButtonKind.secondary,
                        height: 26,
                        onPressed: busy || incompatible
                            ? null
                            : onInstallOrUpdate,
                        child: Text(busy ? '升级中…' : '升级'),
                      )
                    : DesktopButton(
                        kind: DesktopButtonKind.secondary,
                        height: 26,
                        onPressed: onSwitchToInstalled,
                        child: const Text('已安装'),
                      )
              else
                DesktopButton(
                  kind: DesktopButtonKind.primary,
                  height: 26,
                  onPressed: busy || incompatible ? null : onInstallOrUpdate,
                  child: Text(busy ? '安装中…' : '安装'),
                ),
            ],
          ),
          if (item.description.isNotEmpty) ...[
            const SizedBox(height: 8),
            Text(
              item.description,
              maxLines: 2,
              overflow: TextOverflow.ellipsis,
              style: DesktopType.caption.copyWith(color: tokens.textSecondary),
            ),
          ],
          const SizedBox(height: 10),
          Container(
            padding: const EdgeInsets.only(top: 8),
            decoration: BoxDecoration(
              border: Border(top: BorderSide(color: tokens.drawerHairline)),
            ),
            child: Row(
              children: [
                Expanded(
                  child: Wrap(
                    spacing: 4,
                    runSpacing: 4,
                    children: [
                      for (final summary in item.contributesSummary.take(3))
                        DesktopBadge(summary),
                    ],
                  ),
                ),
                DesktopButton(
                  kind: DesktopButtonKind.ghost,
                  height: 24,
                  onPressed: onInspect,
                  child: const Text('查看详情', style: DesktopType.micro),
                ),
              ],
            ),
          ),
        ],
      ),
    );
  }
}

/// 市场源管理弹窗（512px 居中：列出已有源 + 刷新/移除 + 添加新市场源）。
Future<void> showPluginMarketplaceManageDialog(
  BuildContext context, {
  required DesktopData data,
  required List<PluginMarketplaceSourceModel> initialSources,
  required VoidCallback onChanged,
}) => showDialog<void>(
  context: context,
  builder: (ctx) => _MarketplaceManageDialog(
    data: data,
    initialSources: initialSources,
    onChanged: onChanged,
  ),
);

final class _MarketplaceManageDialog extends StatefulWidget {
  const _MarketplaceManageDialog({
    required this.data,
    required this.initialSources,
    required this.onChanged,
  });

  final DesktopData data;
  final List<PluginMarketplaceSourceModel> initialSources;
  final VoidCallback onChanged;

  @override
  State<_MarketplaceManageDialog> createState() =>
      _MarketplaceManageDialogState();
}

final class _MarketplaceManageDialogState
    extends State<_MarketplaceManageDialog> {
  late List<PluginMarketplaceSourceModel> _sources = widget.initialSources;
  final _nameController = TextEditingController();
  final _refController = TextEditingController();
  final _urlController = TextEditingController();
  bool _adding = false;
  String? _actionId;
  String _error = '';

  @override
  void dispose() {
    _nameController.dispose();
    _refController.dispose();
    _urlController.dispose();
    super.dispose();
  }

  Future<void> _reload() async {
    try {
      final list = await desktopSharedApi(
        widget.data,
      ).fetchPluginMarketplaces(widget.data.endpoint);
      if (mounted) setState(() => _sources = list);
      widget.onChanged();
    } catch (_) {}
  }

  Future<void> _add() async {
    final url = _urlController.text.trim();
    if (!RegExp(
      r'^(https://|ssh://|git@)',
      caseSensitive: false,
    ).hasMatch(url)) {
      setState(() => _error = '请输入 https://、ssh:// 或 git@ 开头的市场 Git 仓库地址');
      return;
    }
    setState(() {
      _adding = true;
      _error = '';
    });
    try {
      await desktopSharedApi(widget.data).addPluginMarketplace(
        widget.data.endpoint,
        name: _nameController.text.trim().isEmpty
            ? null
            : _nameController.text.trim(),
        url: url,
        ref: _refController.text.trim().isEmpty
            ? null
            : _refController.text.trim(),
      );
      _nameController.clear();
      _refController.clear();
      _urlController.clear();
      if (!mounted) return;
      desktopToast(context, '已添加插件市场源');
      await _reload();
    } catch (err) {
      if (mounted) {
        setState(() => _error = err.toString().replaceFirst('Exception: ', ''));
      }
    } finally {
      if (mounted) setState(() => _adding = false);
    }
  }

  @override
  Widget build(BuildContext context) {
    final tokens = RcodexDesktopTokens.of(context);
    return Dialog(
      backgroundColor: tokens.popover,
      shape: RoundedRectangleBorder(
        borderRadius: BorderRadius.circular(DesktopRadius.xl),
      ),
      child: ConstrainedBox(
        constraints: const BoxConstraints(maxWidth: 512, maxHeight: 620),
        child: Padding(
          padding: const EdgeInsets.all(20),
          child: SingleChildScrollView(
            child: Column(
              mainAxisSize: MainAxisSize.min,
              crossAxisAlignment: CrossAxisAlignment.stretch,
              children: [
                Text('管理市场源 (${_sources.length})', style: DesktopType.title),
                const SizedBox(height: 12),
                if (_sources.isEmpty)
                  Text(
                    '暂无已配置的市场源',
                    style: DesktopType.caption.copyWith(
                      color: tokens.textMuted,
                    ),
                  )
                else
                  for (final s in _sources)
                    Container(
                      margin: const EdgeInsets.only(bottom: 8),
                      padding: const EdgeInsets.symmetric(
                        horizontal: 10,
                        vertical: 8,
                      ),
                      decoration: BoxDecoration(
                        color: tokens.muted.withValues(alpha: 0.3),
                        borderRadius: BorderRadius.circular(DesktopRadius.md),
                      ),
                      child: Row(
                        children: [
                          Expanded(
                            child: Column(
                              crossAxisAlignment: CrossAxisAlignment.start,
                              children: [
                                Wrap(
                                  spacing: 6,
                                  crossAxisAlignment: WrapCrossAlignment.center,
                                  children: [
                                    Text(s.name, style: DesktopType.ui),
                                    if (s.builtin) const DesktopBadge('内置'),
                                    DesktopBadge('${s.pluginCount ?? 0} 插件'),
                                  ],
                                ),
                                const SizedBox(height: 2),
                                Text(
                                  s.url,
                                  maxLines: 1,
                                  overflow: TextOverflow.ellipsis,
                                  style: DesktopType.code.copyWith(
                                    fontSize: 10.5,
                                    color: tokens.textMuted,
                                  ),
                                ),
                              ],
                            ),
                          ),
                          DesktopIconAction(
                            DesktopGlyph.refresh,
                            '刷新索引',
                            _actionId == s.id
                                ? null
                                : () async {
                                    setState(() => _actionId = s.id);
                                    try {
                                      await desktopSharedApi(
                                        widget.data,
                                      ).refreshPluginMarketplace(
                                        widget.data.endpoint,
                                        s.id,
                                      );
                                      await _reload();
                                    } finally {
                                      if (mounted) {
                                        setState(() => _actionId = null);
                                      }
                                    }
                                  },
                          ),
                          if (!s.builtin)
                            DesktopIconAction(
                              DesktopGlyph.trash2,
                              '移除市场源',
                              _actionId == s.id
                                  ? null
                                  : () async {
                                      setState(() => _actionId = s.id);
                                      try {
                                        await desktopSharedApi(
                                          widget.data,
                                        ).removePluginMarketplace(
                                          widget.data.endpoint,
                                          s.id,
                                        );
                                        await _reload();
                                      } finally {
                                        if (mounted) {
                                          setState(() => _actionId = null);
                                        }
                                      }
                                    },
                            ),
                        ],
                      ),
                    ),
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
                      const Text('添加市场源', style: DesktopType.ui),
                      const SizedBox(height: 8),
                      Row(
                        children: [
                          Expanded(
                            child: TextField(
                              controller: _nameController,
                              enabled: !_adding,
                              decoration: const InputDecoration(
                                isDense: true,
                                labelText: '显示名称（可选）',
                              ),
                            ),
                          ),
                          const SizedBox(width: 8),
                          Expanded(
                            child: TextField(
                              controller: _refController,
                              enabled: !_adding,
                              decoration: const InputDecoration(
                                isDense: true,
                                labelText: '分支（可选）',
                                hintText: 'main',
                              ),
                            ),
                          ),
                        ],
                      ),
                      const SizedBox(height: 8),
                      TextField(
                        controller: _urlController,
                        enabled: !_adding,
                        decoration: const InputDecoration(
                          isDense: true,
                          labelText: '仓库地址',
                          hintText:
                              'https://github.com/your-org/rcodex-marketplace.git',
                        ),
                      ),
                      if (_error.isNotEmpty) ...[
                        const SizedBox(height: 6),
                        Text(
                          _error,
                          style: DesktopType.caption.copyWith(
                            color: tokens
                                .semantic(DesktopTone.danger)
                                .foreground,
                          ),
                        ),
                      ],
                      const SizedBox(height: 10),
                      Align(
                        alignment: Alignment.centerRight,
                        child: DesktopButton(
                          kind: DesktopButtonKind.primary,
                          height: 28,
                          onPressed: _adding ? null : () => unawaited(_add()),
                          child: Text(_adding ? '添加中…' : '添加市场源'),
                        ),
                      ),
                    ],
                  ),
                ),
                const SizedBox(height: 14),
                Align(
                  alignment: Alignment.centerRight,
                  child: DesktopButton(
                    kind: DesktopButtonKind.secondary,
                    onPressed: () => Navigator.of(context).pop(),
                    child: const Text('完成'),
                  ),
                ),
              ],
            ),
          ),
        ),
      ),
    );
  }
}

/// 市场插件 400px 右侧详情抽屉（自适应遮罩 + Escape 关闭）。
final class PluginMarketplaceDetailDrawerOverlay extends StatelessWidget {
  const PluginMarketplaceDetailDrawerOverlay({
    super.key,
    required this.item,
    required this.installed,
    required this.busy,
    required this.onClose,
    required this.onInstallOrUpdate,
    required this.onSwitchToInstalled,
  });

  final PluginCatalogItemModel item;
  final UserPluginModel? installed;
  final bool busy;
  final VoidCallback onClose;
  final VoidCallback onInstallOrUpdate;
  final VoidCallback onSwitchToInstalled;

  @override
  Widget build(BuildContext context) {
    final tokens = RcodexDesktopTokens.of(context);
    final isVerified = item.trustTier == 'verified' || item.verified;
    final hasUpdate =
        installed != null &&
        (item.hasUpdate ||
            (installed!.version != null && installed!.version != item.version));
    return DesktopSheetOverlay(
      onClose: onClose,
      child: Focus(
        autofocus: true,
        child: DesktopSheetShell(
          width: 400,
          onClose: onClose,
          header: Wrap(
            spacing: 6,
            crossAxisAlignment: WrapCrossAlignment.center,
            children: [
              Text(item.name, style: DesktopType.title),
              Text(
                'v${item.version}',
                style: DesktopType.code.copyWith(color: tokens.textMuted),
              ),
              DesktopBadge(
                isVerified ? '官方认证' : '社区',
                tone: isVerified ? DesktopTone.success : DesktopTone.warning,
              ),
            ],
          ),
          body: ListView(
            padding: const EdgeInsets.all(16),
            children: [
              if (item.description.isNotEmpty) ...[
                Text(
                  item.description,
                  style: DesktopType.body.copyWith(color: tokens.textSecondary),
                ),
                const SizedBox(height: 14),
              ],
              Text(
                '仓库来源：${item.repoUrl}',
                style: DesktopType.code.copyWith(
                  fontSize: 11,
                  color: tokens.textMuted,
                ),
              ),
              if ((item.author ?? '').isNotEmpty) ...[
                const SizedBox(height: 6),
                Text('作者：${item.author}', style: DesktopType.caption),
              ],
              const SizedBox(height: 16),
              Text(
                '声明能力 (${item.capabilities.length})',
                style: DesktopType.caption.copyWith(
                  fontWeight: FontWeight.w600,
                ),
              ),
              const SizedBox(height: 8),
              if (item.capabilities.isEmpty)
                Text(
                  '未声明额外敏感能力',
                  style: DesktopType.caption.copyWith(color: tokens.textMuted),
                )
              else
                for (final cap in item.capabilities)
                  Container(
                    margin: const EdgeInsets.only(bottom: 6),
                    padding: const EdgeInsets.symmetric(
                      horizontal: 10,
                      vertical: 7,
                    ),
                    decoration: BoxDecoration(
                      color: tokens.muted.withValues(alpha: 0.35),
                      borderRadius: BorderRadius.circular(DesktopRadius.md),
                      border: Border.all(color: tokens.drawerHairline),
                    ),
                    child: Row(
                      children: [
                        Expanded(
                          child: Text(
                            formatPluginCapabilityLabel(
                              cap,
                              item.networkEgressAllowlist,
                            ),
                            style: DesktopType.caption,
                          ),
                        ),
                        if (isHighRiskPluginCapability(cap))
                          const DesktopBadge('高权限', tone: DesktopTone.warning),
                      ],
                    ),
                  ),
            ],
          ),
          footer: Row(
            mainAxisAlignment: MainAxisAlignment.end,
            children: [
              DesktopButton(
                kind: DesktopButtonKind.ghost,
                onPressed: onClose,
                child: const Text('关闭'),
              ),
              const SizedBox(width: 8),
              if (installed != null && !hasUpdate)
                DesktopButton(
                  kind: DesktopButtonKind.secondary,
                  onPressed: onSwitchToInstalled,
                  child: const Text('在已安装中查看'),
                )
              else
                DesktopButton(
                  kind: DesktopButtonKind.primary,
                  onPressed: busy || !item.compatible
                      ? null
                      : onInstallOrUpdate,
                  child: Text(busy ? '处理中…' : (hasUpdate ? '升级插件' : '一键安装')),
                ),
            ],
          ),
        ),
      ),
    );
  }
}
