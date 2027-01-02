import '../di/app_scope.dart';
import '../routing/app_router.dart';
import '../features/settings/state/version_upgrade_controller.dart';
import '../widgets/target_controller_state.dart';
import 'dart:async';

import 'package:flutter/material.dart';

import '../l10n/app_text.dart';
import 'package:flutter/services.dart';
import 'package:package_info_plus/package_info_plus.dart';
import 'package:url_launcher/url_launcher.dart';
import '../services/token_usage_poster_share_service.dart';
import '../theme/app_theme_tokens.dart';
import '../widgets/app_brand_mark.dart';
import '../widgets/app_modal_bottom_sheet.dart';
import '../models/gateway_namespace.dart';
import '../widgets/app_floating_app_bar.dart';
import '../widgets/app_toast.dart';
import '../widgets/settings_scaffold.dart';
import '../widgets/settings_ui.dart';
import '../widgets/wecom_community_sheet.dart';
import 'document_viewer_screen.dart';

class VersionUpgradeScreen extends StatefulWidget {
  const VersionUpgradeScreen({
    super.key,
    this.namespace,
    this.gatewayApi = const GatewayApi(),
    this.updateManifestApi,
    this.appUpdateService,
    this.wecomShareService,
    this.wecomImageProviderBuilder,
  });

  final GatewayNamespace? namespace;
  final GatewayApi gatewayApi;
  final UpdateManifestApi? updateManifestApi;
  final AppUpdateService? appUpdateService;
  final TokenUsagePosterShareService? wecomShareService;
  final WecomQrImageProviderBuilder? wecomImageProviderBuilder;

  @override
  State<VersionUpgradeScreen> createState() => _VersionUpgradeScreenState();
}

class _VersionUpgradeScreenState extends State<VersionUpgradeScreen>
    with TargetControllerState<VersionUpgradeScreen, VersionUpgradeController> {
  @override
  Object identityOf(VersionUpgradeScreen page) => (
    page.namespace?.id,
    page.namespace?.config,
    page.gatewayApi,
    page.updateManifestApi,
    page.appUpdateService,
  );
  @override
  VersionUpgradeController createController() => VersionUpgradeController(
    namespace: widget.namespace,
    gatewayApi: widget.gatewayApi,
    updateManifestApi: widget.updateManifestApi,
    updateService: widget.appUpdateService ?? AppScope.read(context).appUpdate,
    failure: (text) => AppToast.showError(context, text),
    success: (text) => AppToast.showSuccess(context, text),
  );
  static const repo = 'https://github.com/liu-x-x-lab/rcodex';
  static const site = 'https://rcodex.org';
  late final _package = PackageInfo.fromPlatform();
  bool _copying = false;
  bool _openingWecomSheet = false;

  Future<void> _openWecomCommunitySheet() async {
    if (_openingWecomSheet) return;
    setState(() => _openingWecomSheet = true);
    try {
      await showWecomCommunitySheet(
        context,
        onOpenWebsite: () => _launch(site),
        shareService: widget.wecomShareService,
        imageProviderBuilder: widget.wecomImageProviderBuilder,
      );
    } finally {
      if (mounted) {
        setState(() => _openingWecomSheet = false);
      } else {
        _openingWecomSheet = false;
      }
    }
  }

  Future<void> _launch(
    String url, {
    LaunchMode mode = LaunchMode.externalApplication,
  }) async {
    try {
      if (await launchUrl(Uri.parse(url), mode: mode)) {
        return;
      }
    } catch (_) {}
    if (mounted) AppToast.showError(context, context.tr('无法打开链接，请稍后重试'));
  }

  Future<bool> _copy() async {
    if (_copying) return false;
    _copying = true;
    try {
      final info = await _package;
      final device = await loadPlatformUsageSnapshot();
      if (!mounted) return false;
      // 白名单组装，绝不复制安装标识、连接地址和账号。
      final text = [
        'rCodex v${info.version} (Build ${info.buildNumber})',
        if (device != null) ...[device.osVersion, device.model],
      ].join(' · ');
      unawaited(HapticFeedback.selectionClick());
      await Clipboard.setData(ClipboardData(text: text));
      if (mounted) AppToast.showSuccess(context, context.tr('已复制版本与设备信息'));
      return true;
    } catch (_) {
      if (mounted) AppToast.showError(context, context.tr('复制失败，请重试'));
      return false;
    } finally {
      _copying = false;
    }
  }

  Future<void> _feedback() async {
    final copy = await showAppModalBottomSheet<bool>(
      context: context,
      showDragHandle: true,
      builder: (ctx) => SafeArea(
        child: SingleChildScrollView(
          child: Column(
            mainAxisSize: MainAxisSize.min,
            children: [
              ListTile(
                leading: const Icon(Icons.copy_rounded),
                title: Text(ctx.tr('复制环境信息并前往反馈')),
                onTap: () => Navigator.pop(ctx, true),
              ),
              ListTile(
                leading: const Icon(Icons.open_in_new_rounded),
                title: Text(ctx.tr('直接打开反馈页面')),
                onTap: () => Navigator.pop(ctx, false),
              ),
            ],
          ),
        ),
      ),
    );
    if (copy == null || !mounted) return;
    if (copy && !await _copy()) return;
    if (mounted) await _launch('$repo/issues');
  }

  void _notes() {
    final c = controller;
    const url = VersionUpgradeController.releaseNotes;
    c.openDetail(() async {
      if (c.namespace == null || c.namespace!.isDemo) {
        await _launch(url, mode: LaunchMode.inAppBrowserView);
        return;
      }
      try {
        final doc = await c.document(url);
        if (!mounted || !c.active) return;
        await AppRouter.pushPage<void>(
          context,
          (_) => DocumentViewerScreen(document: doc),
        );
      } catch (_) {
        if (mounted && c.active) {
          AppToast.showError(context, context.tr('加载失败，请重试'));
        }
      }
    }, documentUrl: url);
  }

  Widget _brand(BuildContext context) {
    final tokens = context.appThemeTokens;
    return Padding(
      padding: const EdgeInsets.fromLTRB(16, 18, 16, 20),
      child: Column(
        children: [
          Container(
            width: 76,
            height: 76,
            alignment: Alignment.center,
            decoration: BoxDecoration(
              color: tokens.surface,
              borderRadius: BorderRadius.circular(20),
            ),
            child: const AppBrandMark(
              size: 64,
              showSurface: false,
              showShadow: false,
            ),
          ),
          const SizedBox(height: 12),
          Text(
            'rCodex',
            style: Theme.of(context).textTheme.headlineSmall?.copyWith(
              fontWeight: FontWeight.w700,
              letterSpacing: -0.4,
            ),
          ),
          const SizedBox(height: 8),
          FutureBuilder<PackageInfo>(
            future: _package,
            builder: (context, snapshot) {
              final info = snapshot.data;
              final version = info == null
                  ? controller.appUpdateStatus?.currentVersion
                  : info.version;
              return Semantics(
                button: true,
                label: context.tr('复制版本与设备信息'),
                child: TextButton(
                  onPressed: info == null ? null : _copy,
                  style: TextButton.styleFrom(
                    minimumSize: const Size(44, 44),
                    foregroundColor: tokens.textSecondary,
                  ),
                  child: DecoratedBox(
                    decoration: BoxDecoration(
                      color: tokens.surfaceSoft,
                      borderRadius: BorderRadius.circular(99),
                    ),
                    child: Padding(
                      padding: const EdgeInsets.symmetric(
                        horizontal: 12,
                        vertical: 6,
                      ),
                      child: Row(
                        mainAxisSize: MainAxisSize.min,
                        children: [
                          Flexible(
                            child: FittedBox(
                              fit: BoxFit.scaleDown,
                              child: Text(
                                version == null
                                    ? '—'
                                    : info == null
                                    ? 'v$version'
                                    : 'v$version (${info.buildNumber})',
                                style: Theme.of(context).textTheme.bodySmall
                                    ?.copyWith(
                                      color: tokens.textSecondary,
                                      fontFeatures: const [
                                        FontFeature.tabularFigures(),
                                      ],
                                    ),
                              ),
                            ),
                          ),
                          const SizedBox(width: 6),
                          const Icon(Icons.copy_rounded, size: 13),
                        ],
                      ),
                    ),
                  ),
                ),
              );
            },
          ),
        ],
      ),
    );
  }

  Widget _updates(BuildContext context) {
    final c = controller;
    final status = c.appUpdateStatus;
    final service = c.updateService;
    final available =
        status != null && (status.hasUpdate || status.forceUpgrade);
    final android = c.isAndroidAppUpdate;
    // 窄屏和大字模式下让版本号独占一行，避免操作名和版本号同时被截断。
    final stacked =
        MediaQuery.sizeOf(context).width < 360 ||
        MediaQuery.textScalerOf(context).scale(1) > 1.25;
    final summary = available
        ? '${context.tr("发现")} v${status.latestVersion}'
        : status == null
        ? null
        : context.tr('已是最新');
    final tokens = context.appThemeTokens;
    return SettingsPanel(
      children: [
        if (status?.forceUpgrade == true)
          SettingsNotice(
            icon: Icons.system_update_rounded,
            message: context.tr('当前 App 版本低于最低兼容要求，建议优先升级'),
          ),
        SettingsActionRow(
          icon: Icons.system_update_rounded,
          title: context.tr('检查更新'),
          loading: c.loading,
          showChevron: false,
          subtitle: c.checkFailed
              ? context.tr('暂未获取到最新版本')
              : stacked || c.loading
              ? summary
              : null,
          trailing: c.checkFailed
              ? Text(context.tr('重试'))
              : stacked || c.loading
              ? null
              : available
              ? Container(
                  constraints: const BoxConstraints(maxWidth: 120),
                  padding: const EdgeInsets.symmetric(
                    horizontal: 8,
                    vertical: 3,
                  ),
                  decoration: BoxDecoration(
                    color: tokens.primarySoft,
                    borderRadius: BorderRadius.circular(99),
                  ),
                  child: Text(
                    summary!,
                    maxLines: 1,
                    overflow: TextOverflow.ellipsis,
                    style: Theme.of(context).textTheme.bodySmall?.copyWith(
                      fontFeatures: const [FontFeature.tabularFigures()],
                    ),
                  ),
                )
              : status != null
              ? Text(context.tr('已是最新'))
              : null,
          onTap: c.loading ? null : c.loadVersionInfo,
        ),
        if (android && service.isDownloading)
          Padding(
            padding: const EdgeInsets.all(12),
            child: Column(
              children: [
                LinearProgressIndicator(
                  value: service.progress,
                  borderRadius: BorderRadius.circular(4),
                ),
                Text(
                  service.progressText(),
                  style: const TextStyle(
                    fontFeatures: [FontFeature.tabularFigures()],
                  ),
                ),
              ],
            ),
          )
        else if (android &&
            (service.isReadyToInstall ||
                (available && status.apkUrl.isNotEmpty)))
          Padding(
            padding: const EdgeInsets.all(8),
            child: FilledButton(
              style: FilledButton.styleFrom(minimumSize: const Size(44, 44)),
              onPressed: () => c.downloadOrInstallPackage(status?.apkUrl ?? ''),
              child: FittedBox(
                fit: BoxFit.scaleDown,
                child: Text(
                  context.tr(service.isReadyToInstall ? '立即安装' : '下载更新'),
                ),
              ),
            ),
          )
        else if (!android && available)
          _external(
            Icons.phone_iphone_rounded,
            '前往 TestFlight 更新',
            'https://testflight.apple.com/join/K5SMwqa4',
          ),
        SettingsActionRow(
          icon: Icons.history_rounded,
          title: context.tr('更新日志'),
          loading: c.openingDetail,
          onTap: c.openingDetail ? null : _notes,
        ),
      ],
    );
  }

  Widget _external(IconData icon, String title, String url, {String? value}) =>
      SettingsActionRow(
        icon: icon,
        title: context.tr(title),
        showChevron: false,
        subtitle: value,
        trailing: const Icon(Icons.open_in_new_rounded, size: 16),
        onTap: () => _launch(url),
      );

  @override
  Widget buildPage(
    BuildContext context,
    VersionUpgradeController controller,
  ) => SettingsScaffold(
    scrollBodyBehindAppBar: true,
    appBar: AppFloatingAppBar(title: Text(context.tr('关于 rCodex'))),
    body: SettingsPageBody(
      children: [
        _brand(context),
        SettingsSectionLabel(context.tr('应用更新')),
        ListenableBuilder(
          listenable: controller.updateService,
          builder: (context, _) => _updates(context),
        ),
        const SettingsSectionGap(),
        SettingsSectionLabel(context.tr('社群与资源')),
        SettingsPanel(
          children: [
            SettingsActionRow(
              icon: Icons.groups_outlined,
              title: context.tr('官方交流群'),
              subtitle: context.tr('微信 / 企业微信扫码加入'),
              subtitleMaxLines: 1,
              showChevron: false,
              trailing: Row(
                mainAxisSize: MainAxisSize.min,
                children: [
                  Icon(
                    Icons.qr_code_2_rounded,
                    size: 17,
                    color: context.appThemeTokens.textMuted,
                  ),
                  const SizedBox(width: 4),
                  Icon(
                    Icons.chevron_right_rounded,
                    size: 18,
                    color: Theme.of(context).colorScheme.onSurfaceVariant,
                  ),
                ],
              ),
              onTap: _openingWecomSheet ? null : _openWecomCommunitySheet,
            ),
            _external(Icons.language_rounded, '官方网站', site),
            _external(
              Icons.code_rounded,
              'GitHub 开源仓库',
              repo,
              value: 'AGPL-3.0',
            ),
            SettingsActionRow(
              icon: Icons.feedback_outlined,
              title: context.tr('问题反馈'),
              onTap: _feedback,
            ),
          ],
        ),
        const SettingsSectionGap(),
        SettingsSectionLabel(context.tr('合规与隐私')),
        SettingsPanel(
          children: [
            _external(Icons.privacy_tip_outlined, '隐私政策', '$site/privacy.html'),
            _external(Icons.description_outlined, '用户协议', '$site/terms.html'),
            SettingsActionRow(
              icon: Icons.article_outlined,
              title: context.tr('开源许可'),
              onTap: () =>
                  showLicensePage(context: context, applicationName: 'rCodex'),
            ),
          ],
        ),
        const SettingsSectionGap(),
        const SettingsPanel(children: [SettingsPreferenceSwitch(usage: true)]),
        Padding(
          padding: const EdgeInsets.symmetric(vertical: 20),
          child: Text(
            context.tr('© 2026 rCodex · AGPL-3.0'),
            textAlign: TextAlign.center,
            style: Theme.of(context).textTheme.labelSmall?.copyWith(
              color: context.appThemeTokens.textMuted,
            ),
          ),
        ),
      ],
    ),
  );
}
