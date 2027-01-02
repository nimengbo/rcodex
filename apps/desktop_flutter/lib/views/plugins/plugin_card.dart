/// 1:1 复刻 Console `PluginCard`（PLG-P0-3：首行身份/设置/Switch/…菜单 + 次行描述 + 底行能力胶囊）。
library;

import 'package:flutter/material.dart';
import 'package:rcodex_protocol/models/user_plugin.dart';
import 'package:rcodex_ui_kit/rcodex_ui_kit.dart';

import 'plugin_helpers.dart';

/// 单列插件卡片。
final class DesktopPluginCard extends StatelessWidget {
  const DesktopPluginCard({
    super.key,
    required this.plugin,
    required this.pluginsDir,
    this.busy = false,
    required this.onToggleEnabled,
    required this.onOpenSettings,
    required this.onOpenPanel,
    required this.onReviewPermissions,
    required this.onOpenAudit,
    required this.onOpenLogs,
    required this.onCheckUpdate,
    required this.onUpdatePlugin,
    required this.onRollbackPlugin,
    required this.onResetCircuit,
    required this.onCopyText,
    required this.onRequestUninstall,
  });

  final UserPluginModel plugin;
  final String pluginsDir;
  final bool busy;
  final VoidCallback onToggleEnabled;
  final VoidCallback onOpenSettings;
  final void Function(PluginPanelDefModel panel) onOpenPanel;
  final VoidCallback onReviewPermissions;
  final VoidCallback onOpenAudit;
  final VoidCallback onOpenLogs;
  final VoidCallback onCheckUpdate;
  final VoidCallback onUpdatePlugin;
  final VoidCallback onRollbackPlugin;
  final VoidCallback onResetCircuit;
  final ValueChanged<String> onCopyText;
  final VoidCallback onRequestUninstall;

  @override
  Widget build(BuildContext context) {
    final tokens = RcodexDesktopTokens.of(context);
    final warning = tokens.semantic(DesktopTone.warning);
    final danger = tokens.semantic(DesktopTone.danger);

    final panels = plugin.capabilities?.panels ?? const [];
    final fileViewers = plugin.capabilities?.fileViewers ?? const [];
    final commands = plugin.capabilities?.commands ?? const [];
    final skills = plugin.capabilities?.skills ?? const [];
    final mcpServers = plugin.capabilities?.mcpServers ?? const [];
    final hookEvents = getPluginHookEvents(plugin);

    final hasManifestError = (plugin.manifestError ?? '').trim().isNotEmpty;
    final hasSchemaOrPanels =
        plugin.settingsSchema.isNotEmpty || panels.isNotEmpty;
    final missingCount = plugin.missingRequiredSettings.length;
    final isBuiltin =
        plugin.trustTier == 'builtin' || plugin.source == 'builtin';
    final canRollback =
        (plugin.canRollback || (plugin.previousVersion?.isNotEmpty ?? false)) &&
        !isBuiltin;
    final hasPrivilegeEscalation =
        !hasManifestError &&
        plugin.needsPermissionConfirm &&
        plugin.addedCapabilities.isNotEmpty;
    final needsPermissionOnly =
        !hasManifestError &&
        plugin.needsPermissionConfirm &&
        !plugin.enabled &&
        !hasPrivilegeEscalation;
    final needsSetup = !hasManifestError && !plugin.enabled && missingCount > 0;
    final nextVersion = plugin.availableUpdateVersion ?? plugin.latestVersion;
    final updateLabel = (nextVersion != null && nextVersion.isNotEmpty)
        ? '可更新 v$nextVersion'
        : '有更新';
    final trust = resolvePluginTrustBadge(plugin);
    final dirPath = (plugin.dirPath ?? plugin.pluginDir ?? '').trim().isNotEmpty
        ? (plugin.dirPath ?? plugin.pluginDir!).trim()
        : (pluginsDir.trim().isNotEmpty
              ? '${pluginsDir.trim().replaceAll(RegExp(r'/+$'), '')}/${plugin.id}'
              : '');

    final exts = <String>{
      for (final viewer in fileViewers)
        for (final ext in viewer.extensions)
          if (ext.trim().isNotEmpty) ext.trim(),
    }.toList(growable: false);

    return DesktopSurface(
      padding: const EdgeInsets.all(16),
      child: Column(
        crossAxisAlignment: CrossAxisAlignment.stretch,
        children: [
          // 首行左：拼图图标 + 名称 + 版本 + 描边信任徽标 + 异常/更新徽标；右：升级 + 设置 + Switch + …菜单
          Row(
            children: [
              Expanded(
                child: Wrap(
                  spacing: 6,
                  runSpacing: 4,
                  crossAxisAlignment: WrapCrossAlignment.center,
                  children: [
                    DesktopIcon(
                      DesktopGlyph.puzzle,
                      size: 16,
                      color: tokens.textMuted,
                    ),
                    Text(
                      plugin.name.isNotEmpty ? plugin.name : plugin.id,
                      style: DesktopType.body.copyWith(
                        fontSize: 14,
                        fontWeight: FontWeight.w600,
                      ),
                    ),
                    if ((plugin.version ?? '').trim().isNotEmpty)
                      Text(
                        'v${plugin.version!.trim()}',
                        style: DesktopType.code.copyWith(
                          fontSize: 12,
                          color: tokens.textMuted,
                        ),
                      ),
                    DesktopBadge(trust.label, tone: trust.tone, outlined: true),
                    if (plugin.hasUpdate)
                      DesktopBadge(updateLabel, tone: DesktopTone.info),
                    if (hasManifestError)
                      const DesktopBadge('清单异常', tone: DesktopTone.danger),
                    if (!hasManifestError && plugin.circuitOpen)
                      const DesktopBadge('运行已暂停', tone: DesktopTone.danger),
                    if (hasPrivilegeEscalation)
                      const DesktopBadge('新增权限待确认', tone: DesktopTone.warning),
                    if (needsPermissionOnly)
                      const DesktopBadge('待确认权限', tone: DesktopTone.warning),
                    if (needsSetup && !hasPrivilegeEscalation)
                      const DesktopBadge('需先配置', tone: DesktopTone.warning),
                  ],
                ),
              ),
              const SizedBox(width: 8),
              Row(
                mainAxisSize: MainAxisSize.min,
                children: [
                  if (plugin.hasUpdate && !hasManifestError) ...[
                    DesktopButton(
                      kind: DesktopButtonKind.secondary,
                      height: 26,
                      onPressed: busy ? null : onUpdatePlugin,
                      child: Row(
                        mainAxisSize: MainAxisSize.min,
                        children: [
                          DesktopIcon(
                            DesktopGlyph.arrowUp,
                            size: 12,
                            color: tokens.textPrimary,
                          ),
                          const SizedBox(width: 4),
                          const Text('升级'),
                        ],
                      ),
                    ),
                    const SizedBox(width: 6),
                  ],
                  if (hasSchemaOrPanels && !hasManifestError) ...[
                    DesktopButton(
                      kind: DesktopButtonKind.secondary,
                      height: 26,
                      onPressed: busy ? null : onOpenSettings,
                      child: Row(
                        mainAxisSize: MainAxisSize.min,
                        children: [
                          DesktopIcon(
                            DesktopGlyph.sliders,
                            size: 12,
                            color: tokens.textPrimary,
                          ),
                          const SizedBox(width: 4),
                          const Text('设置'),
                          if (missingCount > 0) ...[
                            const SizedBox(width: 4),
                            Container(
                              width: 6,
                              height: 6,
                              decoration: BoxDecoration(
                                color: warning.base,
                                shape: BoxShape.circle,
                              ),
                            ),
                          ],
                        ],
                      ),
                    ),
                    const SizedBox(width: 8),
                  ],
                  if (busy) ...[
                    const DesktopSpinner(size: 14),
                    const SizedBox(width: 8),
                  ],
                  DesktopSwitch(
                    value: plugin.enabled,
                    onChanged: (busy || hasManifestError)
                        ? (_) {}
                        : (_) => onToggleEnabled(),
                  ),
                  const SizedBox(width: 4),
                  PopupMenuButton<String>(
                    tooltip: '更多操作',
                    enabled: !busy,
                    padding: EdgeInsets.zero,
                    onSelected: (action) {
                      switch (action) {
                        case 'audit':
                          onOpenAudit();
                        case 'logs':
                          onOpenLogs();
                        case 'check_update':
                          onCheckUpdate();
                        case 'rollback':
                          onRollbackPlugin();
                        case 'copy_dir':
                          if (dirPath.isNotEmpty) onCopyText(dirPath);
                        case 'copy_repo':
                          if ((plugin.repoUrl ?? '').isNotEmpty) {
                            onCopyText(plugin.repoUrl!);
                          }
                        case 'uninstall':
                          onRequestUninstall();
                      }
                    },
                    itemBuilder: (ctx) => [
                      PopupMenuItem<String>(
                        value: 'audit',
                        height: 34,
                        child: _MenuEntry(
                          icon: DesktopGlyph.shieldCheck,
                          label: '权限与审计',
                          color: tokens.textPrimary,
                        ),
                      ),
                      PopupMenuItem<String>(
                        value: 'logs',
                        height: 34,
                        child: _MenuEntry(
                          icon: DesktopGlyph.fileText,
                          label: '查看日志',
                          color: tokens.textPrimary,
                        ),
                      ),
                      if (plugin.source == 'git' ||
                          (plugin.repoUrl?.isNotEmpty ?? false))
                        PopupMenuItem<String>(
                          value: 'check_update',
                          height: 34,
                          child: _MenuEntry(
                            icon: DesktopGlyph.refresh,
                            label: '检查更新',
                            color: tokens.textPrimary,
                          ),
                        ),
                      if (canRollback)
                        PopupMenuItem<String>(
                          value: 'rollback',
                          height: 34,
                          child: _MenuEntry(
                            icon: DesktopGlyph.undo2,
                            label: (plugin.previousVersion?.isNotEmpty ?? false)
                                ? '回滚至 v${plugin.previousVersion}'
                                : '回滚至上一版本',
                            color: tokens.textPrimary,
                          ),
                        ),
                      if ((!isBuiltin && dirPath.isNotEmpty) ||
                          (plugin.repoUrl?.isNotEmpty ?? false)) ...[
                        const PopupMenuDivider(height: 8),
                        if (!isBuiltin && dirPath.isNotEmpty)
                          PopupMenuItem<String>(
                            value: 'copy_dir',
                            height: 34,
                            child: _MenuEntry(
                              icon: DesktopGlyph.copy,
                              label: '复制目录路径',
                              color: tokens.textPrimary,
                            ),
                          ),
                        if ((plugin.repoUrl?.isNotEmpty ?? false))
                          PopupMenuItem<String>(
                            value: 'copy_repo',
                            height: 34,
                            child: _MenuEntry(
                              icon: DesktopGlyph.copy,
                              label: '复制仓库地址',
                              color: tokens.textPrimary,
                            ),
                          ),
                      ],
                      if (!isBuiltin) ...[
                        const PopupMenuDivider(height: 8),
                        PopupMenuItem<String>(
                          value: 'uninstall',
                          height: 34,
                          child: _MenuEntry(
                            icon: DesktopGlyph.trash2,
                            label: '卸载',
                            color: danger.foreground,
                          ),
                        ),
                      ],
                    ],
                    child: Container(
                      width: 28,
                      height: 28,
                      alignment: Alignment.center,
                      decoration: BoxDecoration(
                        borderRadius: BorderRadius.circular(DesktopRadius.md),
                      ),
                      child: DesktopIcon(
                        DesktopGlyph.moreHorizontal,
                        size: 16,
                        color: tokens.textMuted,
                      ),
                    ),
                  ),
                ],
              ),
            ],
          ),

          if ((plugin.description ?? '').trim().isNotEmpty) ...[
            const SizedBox(height: 8),
            Text(
              plugin.description!.trim(),
              maxLines: 2,
              overflow: TextOverflow.ellipsis,
              style: DesktopType.caption.copyWith(
                color: tokens.textMuted,
                height: 1.5,
              ),
            ),
          ],

          // 底行：能力摘要胶囊（面板点击可直开沙箱）
          if (panels.isNotEmpty ||
              fileViewers.isNotEmpty ||
              commands.isNotEmpty ||
              hookEvents.isNotEmpty ||
              skills.isNotEmpty ||
              mcpServers.isNotEmpty) ...[
            const SizedBox(height: 10),
            Wrap(
              spacing: 6,
              runSpacing: 6,
              children: [
                if (panels.isNotEmpty)
                  Tooltip(
                    message:
                        '提供工作区界面：${panels.map((p) => p.title.isNotEmpty ? p.title : p.id).join('、')}',
                    child: InkWell(
                      borderRadius: BorderRadius.circular(DesktopRadius.pill),
                      onTap: (plugin.enabled && !plugin.needsPermissionConfirm)
                          ? () => onOpenPanel(panels.first)
                          : null,
                      child: DesktopBadge('面板 ×${panels.length}'),
                    ),
                  ),
                if (fileViewers.isNotEmpty)
                  Tooltip(
                    message:
                        '打开器：${fileViewers.map((v) => v.title).join('、')}；支持后缀：${exts.join('、')}',
                    child: DesktopBadge(
                      exts.length <= 1
                          ? '文件打开 · ${exts.firstOrNull ?? '通用'}'
                          : '文件打开 · ${exts.first} (+${exts.length - 1})',
                    ),
                  ),
                if (commands.isNotEmpty)
                  Tooltip(
                    message:
                        '快捷命令：${commands.map((c) => c.title.isNotEmpty ? c.title : c.id).join('、')}',
                    child: DesktopBadge('命令 ×${commands.length}'),
                  ),
                if (hookEvents.isNotEmpty)
                  Tooltip(
                    message:
                        '监听事件：${hookEvents.map(formatPluginEventLabel).join('、')}',
                    child: DesktopBadge('Hook · ${hookEvents.length} 项事件'),
                  ),
                if (skills.isNotEmpty) DesktopBadge('兼容技能 ×${skills.length}'),
                if (mcpServers.isNotEmpty)
                  DesktopBadge('兼容 MCP ×${mcpServers.length}'),
              ],
            ),
          ],

          // 异常/提权/熔断按需条（仅对应状态出现）
          if (plugin.needsPermissionConfirm) ...[
            const SizedBox(height: 10),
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
                    DesktopGlyph.shieldAlert,
                    size: 14,
                    color: warning.foreground,
                  ),
                  const SizedBox(width: 8),
                  Expanded(
                    child: Text(
                      hasPrivilegeEscalation
                          ? '新版申请了新的权限（${plugin.addedCapabilities.map((c) => formatPluginCapabilityLabel(c, plugin.networkEgressAllowlist)).join('、')}），已暂停启用'
                          : '插件包含敏感运行权限声明，需审核确认后才能启用',
                      style: DesktopType.caption.copyWith(
                        color: warning.foreground,
                      ),
                    ),
                  ),
                  if (canRollback && hasPrivilegeEscalation) ...[
                    const SizedBox(width: 8),
                    DesktopButton(
                      kind: DesktopButtonKind.secondary,
                      height: 26,
                      onPressed: busy ? null : onRollbackPlugin,
                      child: const Text('回滚'),
                    ),
                  ],
                  const SizedBox(width: 8),
                  DesktopButton(
                    kind: DesktopButtonKind.primary,
                    height: 26,
                    onPressed: busy ? null : onReviewPermissions,
                    child: const Text('审核权限'),
                  ),
                ],
              ),
            ),
          ],
          if (hasManifestError || plugin.circuitOpen) ...[
            const SizedBox(height: 10),
            Container(
              padding: const EdgeInsets.symmetric(horizontal: 12, vertical: 8),
              decoration: BoxDecoration(
                color: danger.soft,
                borderRadius: BorderRadius.circular(DesktopRadius.md),
                border: Border.all(color: danger.border),
              ),
              child: Row(
                children: [
                  DesktopIcon(
                    DesktopGlyph.alertTriangle,
                    size: 14,
                    color: danger.foreground,
                  ),
                  const SizedBox(width: 8),
                  Expanded(
                    child: Text(
                      hasManifestError
                          ? '清单异常：${plugin.manifestError}'
                          : '插件连续异常触发保护性暂停${(plugin.lastError ?? '').isNotEmpty ? '：${plugin.lastError}' : ''}',
                      style: DesktopType.caption.copyWith(
                        color: danger.foreground,
                      ),
                    ),
                  ),
                  if (plugin.circuitOpen && !hasManifestError) ...[
                    const SizedBox(width: 8),
                    DesktopButton(
                      kind: DesktopButtonKind.secondary,
                      height: 26,
                      onPressed: busy ? null : onResetCircuit,
                      child: const Text('复位恢复'),
                    ),
                  ],
                ],
              ),
            ),
          ],
        ],
      ),
    );
  }
}

final class _MenuEntry extends StatelessWidget {
  const _MenuEntry({
    required this.icon,
    required this.label,
    required this.color,
  });

  final DesktopGlyph icon;
  final String label;
  final Color color;

  @override
  Widget build(BuildContext context) {
    return Row(
      mainAxisSize: MainAxisSize.min,
      children: [
        DesktopIcon(icon, size: 13, color: color),
        const SizedBox(width: 8),
        Text(label, style: DesktopType.caption.copyWith(color: color)),
      ],
    );
  }
}
