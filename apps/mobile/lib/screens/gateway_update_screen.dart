import '../di/app_scope.dart';
import '../features/settings/state/gateway_update_page_controller.dart';
import '../theme/app_theme_tokens.dart';
import '../widgets/target_controller_state.dart';
import 'dart:async';
import 'package:flutter/material.dart';
import 'package:rcodex_protocol/models/diagnostics_info.dart';
import 'package:url_launcher/url_launcher.dart';
import '../l10n/app_text.dart';
import '../models/gateway_namespace.dart';

import '../widgets/app_floating_app_bar.dart';
import '../widgets/settings_scaffold.dart';
import '../widgets/settings_ui.dart';

class GatewayUpdateScreen extends StatefulWidget {
  const GatewayUpdateScreen({
    super.key,
    required this.namespace,
    this.api = const GatewayApi(),
  });
  final GatewayNamespace namespace;
  final GatewayApi api;

  @override
  State<GatewayUpdateScreen> createState() => _GatewayUpdateScreenState();
}

class _GatewayUpdateScreenState extends State<GatewayUpdateScreen>
    with
        TargetControllerState<
          GatewayUpdateScreen,
          GatewayUpdatePageController
        > {
  bool _highlightsExpanded = false;

  @override
  Object identityOf(GatewayUpdateScreen page) =>
      (page.namespace.id, page.namespace.config, page.api);
  @override
  GatewayUpdatePageController createController() => GatewayUpdatePageController(
    namespace: widget.namespace,
    api: widget.api,
    binding: AppScope.read(context).binding,
  );

  Future<void> _openReleaseNotes(String rawUrl) async {
    final safe = GatewayUpdateInfoModel.sanitizeHttpUrl(rawUrl);
    if (safe.isEmpty) return;
    final uri = Uri.tryParse(safe);
    if (uri == null) return;
    await launchUrl(uri, mode: LaunchMode.externalApplication);
  }

  Widget _buildReleaseHighlightsPanel(
    BuildContext context, {
    required List<String> highlights,
    required String version,
    required String releaseNotesUrl,
  }) {
    final tokens = context.appThemeTokens;
    final hasOverflow = highlights.length > 3;
    final visible = (!hasOverflow || _highlightsExpanded)
        ? highlights
        : highlights.take(3).toList(growable: false);
    final safeUrl = GatewayUpdateInfoModel.sanitizeHttpUrl(releaseNotesUrl);

    return SettingsPanel(
      key: const ValueKey('gateway-update-highlights-panel'),
      children: [
        Padding(
          padding: const EdgeInsets.fromLTRB(14, 12, 14, 12),
          child: Column(
            crossAxisAlignment: CrossAxisAlignment.stretch,
            children: [
              Row(
                children: [
                  Expanded(
                    child: Text(
                      context.tr('更新内容'),
                      style: Theme.of(context).textTheme.labelLarge?.copyWith(
                        fontSize: 12.5,
                        fontWeight: FontWeight.w600,
                        color: tokens.textSecondary,
                      ),
                    ),
                  ),
                  if (version.isNotEmpty)
                    Text(
                      context.tr('v$version'),
                      style: Theme.of(context).textTheme.bodySmall?.copyWith(
                        fontSize: 11.5,
                        color: tokens.textMuted,
                        fontFeatures: const [FontFeature.tabularFigures()],
                      ),
                    ),
                ],
              ),
              const SizedBox(height: 10),
              for (var i = 0; i < visible.length; i++) ...[
                if (i > 0) const SizedBox(height: 8),
                Row(
                  crossAxisAlignment: CrossAxisAlignment.start,
                  children: [
                    Padding(
                      padding: const EdgeInsets.only(top: 7),
                      child: Container(
                        width: 5,
                        height: 5,
                        decoration: BoxDecoration(
                          shape: BoxShape.circle,
                          color: i == 0 ? tokens.primary : tokens.textMuted,
                        ),
                      ),
                    ),
                    const SizedBox(width: 8),
                    Expanded(
                      child: Text(
                        visible[i],
                        style: Theme.of(context).textTheme.bodyMedium?.copyWith(
                          fontSize: 13.5,
                          height: 1.48,
                          color: tokens.textPrimary,
                        ),
                      ),
                    ),
                  ],
                ),
              ],
              if (hasOverflow || safeUrl.isNotEmpty) ...[
                const SizedBox(height: 6),
                Wrap(
                  spacing: 8,
                  runSpacing: 4,
                  crossAxisAlignment: WrapCrossAlignment.center,
                  children: [
                    if (hasOverflow)
                      TextButton(
                        key: const ValueKey('gateway-highlights-toggle'),
                        style: TextButton.styleFrom(
                          minimumSize: const Size(44, 44),
                          padding: const EdgeInsets.symmetric(horizontal: 8),
                        ),
                        onPressed: () => setState(
                          () => _highlightsExpanded = !_highlightsExpanded,
                        ),
                        child: Text(
                          _highlightsExpanded
                              ? context.tr('收起')
                              : AppText.isCurrentEnglish
                              ? 'Show all ${highlights.length}'
                              : '展开全部 ${highlights.length} 条',
                        ),
                      ),
                    if (safeUrl.isNotEmpty)
                      TextButton(
                        key: const ValueKey('gateway-release-notes-link'),
                        style: TextButton.styleFrom(
                          minimumSize: const Size(44, 44),
                          padding: const EdgeInsets.symmetric(horizontal: 8),
                        ),
                        onPressed: () => unawaited(_openReleaseNotes(safeUrl)),
                        child: Text('${context.tr('查看完整说明')} ↗'),
                      ),
                  ],
                ),
              ],
            ],
          ),
        ),
      ],
    );
  }
  Future<void> _restart() async {
    final controller = this.controller;
    final confirmed = await showSettingsConfirmDialog(
      context: context,
      title: context.tr('重启并生效'),
      message: context.tr('重启会短暂断开连接，正在运行的任务可能中断。是否继续？'),
      confirmLabel: context.tr('重启并生效'),
      icon: Icons.restart_alt_rounded,
    );
    if (mounted && controller.active && confirmed) {
      await controller.update.restart();
    }
  }

  @override
  Widget buildPage(
    BuildContext context,
    GatewayUpdatePageController controller,
  ) {
    final status = controller.update.status;
    final stage = controller.update.stage;
    final requiresManualUpdate =
        status?.supported == false &&
        controller.update.errorMessage == null &&
        controller.update.manifest?.hasUpdate == true;
    final label = switch (stage) {
      'checking' => '正在检查更新',
      'installing' => '正在下载并安装',
      'verifying' => '正在校验安装',
      'ready' => '安装完成，等待重启',
      'restarting' || 'reconnecting' => '正在重连服务端',
      'confirming' => '正在确认安装状态',
      'completed' => '新版本已生效',
      'failed' => '更新未完成',
      _ =>
        controller.update.errorMessage != null
            ? '请重新检查更新状态'
            : requiresManualUpdate
            ? '请在部署设备上更新'
            : controller.update.manifest?.hasUpdate == true
            ? '发现新版本'
            : controller.update.manifest != null
            ? '已是最新版本'
            : '正在检查更新',
    };
    final stages = <String>['检查更新', '下载并安装', '校验安装', '等待重启'];
    final stageIndex = status?.canRestart == true
        ? 3
        : switch (stage) {
            'installing' || 'confirming' => 1,
            'verifying' => 2,
            'ready' || 'restarting' || 'reconnecting' || 'completed' => 3,
            _ => 0,
          };
    return SettingsScaffold(
      scrollBodyBehindAppBar: true,
      appBar: AppFloatingAppBar(title: Text(context.tr('更新服务端'))),
      body: SettingsPageBody(
        children: [
          if (controller.update.errorMessage case final error?) ...[
            SettingsNotice(
              message: context.tr(error),
              tone: SettingsNoticeTone.danger,
            ),
            Align(
              alignment: Alignment.centerRight,
              child: TextButton(
                onPressed: controller.update.busy
                    ? null
                    : () => controller.update.refresh(),
                child: Text(context.tr('重试')),
              ),
            ),
          ],
          SettingsPanel(
            children: [
              SettingsInfoRow(
                icon: Icons.dns_outlined,
                title: widget.namespace.name,
                value: widget.namespace.config.baseUrl,
              ),
            ],
          ),
          const SettingsSectionGap(),
          if (controller.update.manifest?.releaseHighlights.isNotEmpty ==
              true) ...[
            _buildReleaseHighlightsPanel(
              context,
              highlights: controller.update.manifest!.releaseHighlights,
              version: controller.update.targetVersion.isNotEmpty
                  ? controller.update.targetVersion
                  : controller.update.manifest!.latestVersion,
              releaseNotesUrl: controller.update.manifest!.releaseNotesUrl,
            ),
            const SettingsSectionGap(),
          ],
          SettingsPanel(
            children: [
              Padding(
                padding: const EdgeInsets.fromLTRB(14, 12, 14, 12),
                child: Column(
                  crossAxisAlignment: CrossAxisAlignment.stretch,
                  children: [
                    Text(
                      context.tr(label),
                      key: const ValueKey('gateway-update-stage'),
                      style: Theme.of(context).textTheme.titleMedium,
                    ),
                    if (status != null) ...[
                      const SizedBox(height: 12),
                      Text('${context.tr('当前运行版本')}：${status.currentVersion}'),
                    ],
                    if (controller.update.targetVersion.isNotEmpty) ...[
                      const SizedBox(height: 6),
                      Text(
                        '${context.tr('目标版本')}：${controller.update.targetVersion}',
                      ),
                    ],
                    if (controller.update.busy ||
                        (controller.update.working &&
                            controller.update.errorMessage == null)) ...[
                      const SizedBox(height: 16),
                      const LinearProgressIndicator(),
                    ],
                    if (status?.installing == true ||
                        status?.canRestart == true) ...[
                      const SizedBox(height: 16),
                      for (var index = 0; index < stages.length; index++)
                        Padding(
                          padding: const EdgeInsets.symmetric(vertical: 5),
                          child: Row(
                            crossAxisAlignment: CrossAxisAlignment.start,
                            children: [
                              Icon(
                                index < stageIndex
                                    ? Icons.check_circle_outline_rounded
                                    : index == stageIndex
                                    ? Icons.radio_button_checked
                                    : Icons.radio_button_unchecked,
                                size: 18,
                                color: index <= stageIndex
                                    ? Theme.of(context).colorScheme.primary
                                    : Theme.of(context).disabledColor,
                              ),
                              const SizedBox(width: 8),
                              Expanded(child: Text(context.tr(stages[index]))),
                            ],
                          ),
                        ),
                    ],
                    if (requiresManualUpdate) ...[
                      const SizedBox(height: 12),
                      Text(context.tr('当前服务端非托管安装，请在部署设备上手动更新。')),
                    ],
                    if (status?.canRestart == true) ...[
                      const SizedBox(height: 12),
                      Text(context.tr('安装已完成，点击“重启并生效”后启用新版本。')),
                    ],
                    const SizedBox(height: 14),
                    Wrap(
                      spacing: 12,
                      runSpacing: 8,
                      children: [
                        if (controller.update.canInstall)
                          FilledButton.icon(
                            onPressed: controller.update.install,
                            icon: const Icon(Icons.system_update_alt_rounded),
                            label: Text(
                              context.tr(
                                status?.phase == 'failed' ? '重试安装' : '下载并安装',
                              ),
                            ),
                          ),
                        if (status?.canRestart == true)
                          FilledButton.icon(
                            onPressed: controller.update.canRestart
                                ? _restart
                                : null,
                            icon: const Icon(Icons.restart_alt_rounded),
                            label: Text(context.tr('重启并生效')),
                          ),
                        FilledButton.tonal(
                          onPressed: controller.update.busy
                              ? null
                              : () => controller.update.refresh(),
                          child: Text(context.tr('重新检查')),
                        ),
                      ],
                    ),
                  ],
                ),
              ),
            ],
          ),
        ],
      ),
    );
  }
}
