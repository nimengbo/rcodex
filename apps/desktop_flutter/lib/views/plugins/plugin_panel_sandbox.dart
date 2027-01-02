/// 插件安全沙箱宿主容器（InAppWebView + 本地薄宿主壳 + rcodex-host-bridge/v1 协议 + 遥测推送）。
library;

import 'dart:async';
import 'dart:convert';

import 'package:flutter/material.dart';
import 'package:flutter_inappwebview/flutter_inappwebview.dart';
import 'package:rcodex_protocol/models/user_plugin.dart';
import 'package:rcodex_ui_kit/rcodex_ui_kit.dart';

import '../../gateway/desktop_data.dart';
import '../desktop_media_preview.dart';
import '../desktop_view_parts.dart';
import 'plugin_host_bridge.dart';
import 'plugin_host_controller.dart';
import 'plugin_slot_registry.dart';
import 'plugin_theme_tokens.dart';

/// 1:1 复刻 Console `PluginPanelSandbox`：
/// - 从 Gateway `/user-plugins/:id/panels/:panelId/bundle` 拉取静态 HTML 并注入 `:root` 主题 CSS 变量；
/// - 包装为本地薄宿主壳（`<iframe sandbox="allow-scripts allow-forms" srcdoc="...">`）；
/// - 建立 `rcodex-host-bridge/v1` 双向桥接、8s 握手超时、`telemetry:read` 实时遥测与崩溃隔离恢复栏。
final class DesktopPluginPanelSandbox extends StatefulWidget {
  const DesktopPluginPanelSandbox({
    super.key,
    required this.data,
    required this.plugin,
    required this.panel,
    this.initialPayload,
    this.activeWorkspaceId,
    this.reloadSignal = 0,
    this.onOpenFile,
    this.onOpenPanel,
    this.onRunCommand,
    this.onOpenAudit,
    this.onOpenLogs,
    this.onRequestRollback,
    this.onDisabled,
    this.webViewBuilder,
  });

  final DesktopData data;
  final UserPluginModel plugin;
  final PluginPanelDefModel panel;
  final Object? initialPayload;
  final String? activeWorkspaceId;
  final int reloadSignal;
  final FutureOr<void> Function(String relPath, {String? viewerId})?
  onOpenFile;
  final FutureOr<void> Function(String panelId, Object? payload)? onOpenPanel;
  final FutureOr<void> Function(String commandId, Object? args)? onRunCommand;
  final VoidCallback? onOpenAudit;
  final VoidCallback? onOpenLogs;
  final VoidCallback? onRequestRollback;
  final VoidCallback? onDisabled;
  final DesktopHtmlWebViewBuilder? webViewBuilder;

  @override
  State<DesktopPluginPanelSandbox> createState() =>
      _DesktopPluginPanelSandboxState();
}

enum _SandboxPhase { loading, ready, timeout, error }

final class _DesktopPluginPanelSandboxState
    extends State<DesktopPluginPanelSandbox> {
  _SandboxPhase _phase = _SandboxPhase.loading;
  String _shellHtml = '';
  String _errorMessage = '';
  bool _deniedCapabilityHint = false;
  int _localReloadNonce = 0;
  bool _disabling = false;
  int _loadEpoch = 0;

  PluginHostBridge? _bridge;
  InAppWebViewController? _webViewController;
  VoidCallback? _telemetryUnsub;
  String? _lastThemeKey;

  String get _capSig => serializePluginCapabilitiesSignature(
    widget.plugin.approvedCapabilities,
    widget.plugin.declaredCapabilities,
  );

  @override
  void initState() {
    super.initState();
    unawaited(_loadAndConnect());
  }

  @override
  void didChangeDependencies() {
    super.didChangeDependencies();
    final tokens = RcodexDesktopTokens.of(context);
    final themeMode = tokens.dark ? 'dark' : 'light';
    final themeTokens = collectDesktopThemeTokens(tokens);
    final nextKey = '$themeMode|${themeTokens['--primary']}';
    if (_lastThemeKey != null && _lastThemeKey != nextKey) {
      _bridge?.pushEvent('theme.changed', {
        'theme': themeMode,
        'themeTokens': themeTokens,
      });
    }
    _lastThemeKey = nextKey;
  }

  @override
  void didUpdateWidget(covariant DesktopPluginPanelSandbox oldWidget) {
    super.didUpdateWidget(oldWidget);
    final oldCapSig = serializePluginCapabilitiesSignature(
      oldWidget.plugin.approvedCapabilities,
      oldWidget.plugin.declaredCapabilities,
    );
    if (oldWidget.plugin.id != widget.plugin.id ||
        oldWidget.panel.id != widget.panel.id ||
        oldWidget.reloadSignal != widget.reloadSignal ||
        oldCapSig != _capSig ||
        !identical(oldWidget.data, widget.data)) {
      unawaited(_loadAndConnect());
      return;
    }
    if (oldWidget.activeWorkspaceId != widget.activeWorkspaceId ||
        oldWidget.initialPayload != widget.initialPayload) {
      _bridge?.pushEvent('activeContext.changed', {
        'activeWorkspaceId': widget.activeWorkspaceId,
        'initialPayload': widget.initialPayload,
      });
    }
  }

  @override
  void dispose() {
    _telemetryUnsub?.call();
    _telemetryUnsub = null;
    _bridge?.destroy();
    _bridge = null;
    super.dispose();
  }

  Future<void> _loadAndConnect() async {
    final epoch = ++_loadEpoch;
    _telemetryUnsub?.call();
    _telemetryUnsub = null;
    _bridge?.destroy();
    _bridge = null;
    _webViewController = null;

    if (widget.webViewBuilder == null && !isDesktopWebView2AvailableSync()) {
      setState(() {
        _phase = _SandboxPhase.loading;
        _errorMessage = '';
        _deniedCapabilityHint = false;
        _shellHtml = '';
      });
      return;
    }

    setState(() {
      _phase = _SandboxPhase.loading;
      _errorMessage = '';
      _deniedCapabilityHint = false;
      _shellHtml = '';
    });

    try {
      final rawHtml = await desktopSharedApi(widget.data)
          .fetchPluginPanelBundleHtml(
            widget.data.endpoint,
            widget.plugin.id,
            widget.panel.id,
          );
      if (!mounted || epoch != _loadEpoch) return;
      if (rawHtml.trim().isEmpty) {
        setState(() {
          _phase = _SandboxPhase.error;
          _errorMessage = '插件面板返回空页面内容。';
        });
        return;
      }

      final tokens = RcodexDesktopTokens.of(context);
      final themeMode = tokens.dark ? 'dark' : 'light';
      final themeTokens = collectDesktopThemeTokens(tokens);
      final themedHtml = injectHostThemeIntoBundleHtml(
        rawHtml,
        themeMode,
        themeTokens,
      );
      final shellHtml = buildPluginHostShellHtml(
        themedBundleHtml: themedHtml,
        title: widget.panel.title.isEmpty
            ? widget.plugin.name
            : widget.panel.title,
      );

      final granted = widget.plugin.approvedCapabilities.isNotEmpty
          ? widget.plugin.approvedCapabilities
          : (widget.plugin.capabilities?.declaredCapabilities ??
                const <String>[]);

      final bridge = PluginHostBridge(
        context: BridgeInitContext(
          pluginId: widget.plugin.id,
          slotId: widget.panel.id,
          theme: themeMode,
          themeTokens: themeTokens,
          locale: 'zh-CN',
          grantedCapabilities: granted,
          activeWorkspaceId: widget.activeWorkspaceId,
          initialPayload: widget.initialPayload,
        ),
        uiHandlers: BridgeUiHandlers(
          getContext: () {
            final curTokens = RcodexDesktopTokens.of(context);
            return {
              'theme': curTokens.dark ? 'dark' : 'light',
              'themeTokens': collectDesktopThemeTokens(curTokens),
              'locale': 'zh-CN',
              if (widget.initialPayload != null)
                'initialPayload': widget.initialPayload,
            };
          },
          notify: (level, message) {
            if (!mounted) return;
            final tone = switch (level) {
              'success' => DesktopTone.success,
              'warning' => DesktopTone.warning,
              'error' => DesktopTone.danger,
              _ => DesktopTone.info,
            };
            desktopToast(context, message, tone: tone);
          },
          confirm: ({required title, description, confirmText}) =>
              _showPluginConfirm(
                title: title,
                description: description,
                confirmText: confirmText,
              ),
          openFile: (relPath, {viewerId}) async {
            final host = PluginHostScope.maybeOf(context);
            if (widget.onOpenFile != null) {
              await widget.onOpenFile!(relPath, viewerId: viewerId);
            } else if (host?.onOpenFile != null) {
              await host!.onOpenFile!(relPath, viewerId: viewerId);
            }
          },
          openPanel: (panelId, payload) async {
            final host = PluginHostScope.maybeOf(context);
            if (widget.onOpenPanel != null) {
              await widget.onOpenPanel!(panelId, payload);
            } else {
              host?.openPanel(widget.plugin.id, panelId, payload: payload);
            }
          },
          runCommand: (commandId, args) async {
            final host = PluginHostScope.maybeOf(context);
            if (widget.onRunCommand != null) {
              await widget.onRunCommand!(commandId, args);
            } else if (host != null && mounted) {
              await host.runCommandById(context, commandId, args);
            }
          },
        ),
        invokeRpc: (method, params) => desktopSharedApi(widget.data)
            .invokePluginRpc(
              widget.data.endpoint,
              widget.plugin.id,
              method: method,
              params: params,
            ),
        postToSandbox: (frame) {
          final ctrl = _webViewController;
          if (ctrl == null) return;
          final payload = jsonEncode(
            frame,
          ).replaceAll('\u2028', r'\u2028').replaceAll('\u2029', r'\u2029');
          unawaited(
            ctrl.evaluateJavascript(
              source:
                  'window.__rcodexReceiveHostFrame && window.__rcodexReceiveHostFrame($payload);',
            ),
          );
        },
        onReady: () {
          if (!mounted || epoch != _loadEpoch) return;
          setState(() => _phase = _SandboxPhase.ready);
          _attachTelemetry();
        },
        onHandshakeTimeout: () {
          if (!mounted || epoch != _loadEpoch) return;
          setState(() {
            _phase = _SandboxPhase.timeout;
            _errorMessage = '插件面板在 8 秒内未完成协议握手，请尝试重新加载或检查插件脚本。';
          });
        },
        onPermissionDenied: (_, _) {
          if (!mounted || epoch != _loadEpoch) return;
          setState(() => _deniedCapabilityHint = true);
        },
      );

      _bridge = bridge;
      setState(() {
        _shellHtml = shellHtml;
        _localReloadNonce += 1;
        // 单测注入 webViewBuilder 时没有真实 WebView 触发 bridge:hello，直接标记 ready
        if (widget.webViewBuilder != null) {
          bridge.handleIncomingFrame({
            'protocol': kPluginHostProtocol,
            'type': 'bridge:hello',
          });
        }
      });
    } catch (err) {
      if (!mounted || epoch != _loadEpoch) return;
      setState(() {
        _phase = _SandboxPhase.error;
        _errorMessage = err.toString().replaceFirst('Exception: ', '');
      });
    }
  }

  void _attachTelemetry() {
    _telemetryUnsub?.call();
    _telemetryUnsub = null;
    if (!widget.plugin.enabled ||
        !hasPluginGrantedCapability(widget.plugin, 'telemetry:read')) {
      return;
    }
    final host = PluginHostScope.maybeOf(context);
    if (host == null) return;
    _telemetryUnsub = host.registerTelemetryListener(widget.plugin.id, (
      eventName,
      payload,
    ) {
      _bridge?.pushEvent(eventName, payload);
    });
  }

  Future<bool> _showPluginConfirm({
    required String title,
    String? description,
    String? confirmText,
  }) async {
    if (!mounted) return false;
    final res = await showDialog<bool>(
      context: context,
      builder: (ctx) {
        final tokens = RcodexDesktopTokens.of(ctx);
        return Dialog(
          backgroundColor: tokens.surfaceL4,
          shape: RoundedRectangleBorder(
            borderRadius: BorderRadius.circular(DesktopRadius.xl),
          ),
          child: ConstrainedBox(
            constraints: const BoxConstraints(maxWidth: 420),
            child: Padding(
              padding: const EdgeInsets.all(20),
              child: Column(
                mainAxisSize: MainAxisSize.min,
                crossAxisAlignment: CrossAxisAlignment.stretch,
                children: [
                  Text(
                    title,
                    style: DesktopType.title.copyWith(
                      fontSize: 15,
                      fontWeight: FontWeight.w600,
                    ),
                  ),
                  if (description != null && description.trim().isNotEmpty) ...[
                    const SizedBox(height: 8),
                    Text(
                      description,
                      style: DesktopType.caption.copyWith(
                        color: tokens.textMuted,
                        height: 1.5,
                      ),
                    ),
                  ],
                  const SizedBox(height: 18),
                  Row(
                    mainAxisAlignment: MainAxisAlignment.end,
                    children: [
                      DesktopButton(
                        kind: DesktopButtonKind.secondary,
                        height: 30,
                        onPressed: () => Navigator.of(ctx).pop(false),
                        child: const Text('取消'),
                      ),
                      const SizedBox(width: 8),
                      DesktopButton(
                        kind: DesktopButtonKind.primary,
                        height: 30,
                        onPressed: () => Navigator.of(ctx).pop(true),
                        child: Text(confirmText ?? '确认'),
                      ),
                    ],
                  ),
                ],
              ),
            ),
          ),
        );
      },
    );
    return res == true;
  }

  Future<void> _disablePlugin() async {
    if (_disabling) return;
    setState(() => _disabling = true);
    try {
      await desktopSharedApi(
        widget.data,
      ).disablePlugin(widget.data.endpoint, widget.plugin.id);
      if (!mounted) return;
      desktopToast(context, '已禁用插件「${widget.plugin.name}」');
      widget.onDisabled?.call();
    } catch (err) {
      if (mounted) desktopToast(context, '停用失败：$err');
    } finally {
      if (mounted) setState(() => _disabling = false);
    }
  }

  @override
  Widget build(BuildContext context) {
    final tokens = RcodexDesktopTokens.of(context);
    if (widget.webViewBuilder == null && !isDesktopWebView2AvailableSync()) {
      return DesktopWebView2UnavailableFallback(
        title: '插件面板「${widget.panel.title}」需要 WebView2 运行时',
        onOpenLogs: widget.onOpenLogs,
        onRetry: () {
          refreshDesktopWebView2Availability();
          unawaited(_loadAndConnect());
        },
      );
    }
    if (_phase == _SandboxPhase.timeout || _phase == _SandboxPhase.error) {
      final danger = tokens.semantic(DesktopTone.danger);
      return Center(
        child: ConstrainedBox(
          constraints: const BoxConstraints(maxWidth: 460),
          child: Container(
            padding: const EdgeInsets.all(20),
            decoration: BoxDecoration(
              color: tokens.card,
              borderRadius: BorderRadius.circular(DesktopRadius.xl),
            ),
            child: Column(
              mainAxisSize: MainAxisSize.min,
              children: [
                DesktopIcon(
                  DesktopGlyph.alertTriangle,
                  size: 28,
                  color: danger.foreground,
                ),
                const SizedBox(height: 10),
                Text(
                  _phase == _SandboxPhase.timeout ? '插件面板加载超时' : '插件面板渲染受限',
                  style: DesktopType.title,
                ),
                const SizedBox(height: 6),
                Text(
                  _errorMessage.isEmpty ? '面板未响应或返回错误。' : _errorMessage,
                  textAlign: TextAlign.center,
                  style: DesktopType.caption.copyWith(
                    color: tokens.textSecondary,
                  ),
                ),
                const SizedBox(height: 16),
                Wrap(
                  spacing: 8,
                  runSpacing: 8,
                  alignment: WrapAlignment.center,
                  children: [
                    DesktopButton(
                      kind: DesktopButtonKind.primary,
                      onPressed: () => unawaited(_loadAndConnect()),
                      child: const Row(
                        mainAxisSize: MainAxisSize.min,
                        children: [
                          DesktopIcon(DesktopGlyph.refresh, size: 13),
                          SizedBox(width: 5),
                          Text('重新加载'),
                        ],
                      ),
                    ),
                    if (widget.onOpenLogs != null)
                      DesktopButton(
                        kind: DesktopButtonKind.secondary,
                        onPressed: widget.onOpenLogs,
                        child: const Text('查看日志'),
                      ),
                    if (widget.onOpenAudit != null)
                      DesktopButton(
                        kind: DesktopButtonKind.secondary,
                        onPressed: widget.onOpenAudit,
                        child: const Text('权限审计'),
                      ),
                    if ((widget.plugin.canRollback ||
                            (widget.plugin.previousVersion?.isNotEmpty ??
                                false)) &&
                        widget.onRequestRollback != null)
                      DesktopButton(
                        kind: DesktopButtonKind.secondary,
                        onPressed: widget.onRequestRollback,
                        child: const Text('回滚版本'),
                      ),
                    DesktopButton(
                      kind: DesktopButtonKind.danger,
                      onPressed: _disabling
                          ? null
                          : () => unawaited(_disablePlugin()),
                      child: Text(_disabling ? '禁用中…' : '禁用插件'),
                    ),
                  ],
                ),
              ],
            ),
          ),
        ),
      );
    }

    if (_shellHtml.isEmpty) {
      return _buildSkeleton(tokens);
    }

    if (widget.webViewBuilder != null) {
      return widget.webViewBuilder!(context, _shellHtml, _localReloadNonce);
    }

    final warning = tokens.semantic(DesktopTone.warning);
    return Stack(
      fit: StackFit.expand,
      children: [
        ColoredBox(
          color: tokens.canvas,
          child: InAppWebView(
            key: ValueKey(
              'plugin-sandbox-${widget.plugin.id}-${widget.panel.id}-$_localReloadNonce',
            ),
            initialData: InAppWebViewInitialData(
              data: _shellHtml,
              mimeType: 'text/html',
              encoding: 'utf-8',
              baseUrl: WebUri('about:blank'),
            ),
            initialSettings: InAppWebViewSettings(
              javaScriptEnabled: true,
              javaScriptCanOpenWindowsAutomatically: false,
              supportMultipleWindows: false,
              allowFileAccessFromFileURLs: false,
              allowUniversalAccessFromFileURLs: false,
              useShouldOverrideUrlLoading: true,
              transparentBackground: true,
            ),
            onWebViewCreated: (controller) {
              _webViewController = controller;
              controller.addJavaScriptHandler(
                handlerName: 'rcodexPluginBridge',
                callback: (args) {
                  if (args.isEmpty) return null;
                  final raw = args.first;
                  if (raw is Map) {
                    unawaited(
                      _bridge?.handleIncomingFrame(
                        raw.cast<String, dynamic>(),
                      ),
                    );
                  }
                  return null;
                },
              );
            },
            shouldOverrideUrlLoading: (controller, navigationAction) async {
              final uri = navigationAction.request.url;
              final raw = uri?.toString() ?? '';
              if (uri == null || raw == 'about:blank' || raw == 'about:srcdoc') {
                return NavigationActionPolicy.ALLOW;
              }
              return NavigationActionPolicy.CANCEL;
            },
          ),
        ),
        if (_phase == _SandboxPhase.loading)
          Positioned.fill(
            child: ColoredBox(
              color: tokens.canvas,
              child: _buildSkeleton(tokens),
            ),
          ),
        if (_deniedCapabilityHint && widget.onOpenAudit != null)
          Positioned(
            left: 12,
            right: 12,
            bottom: 12,
            child: Container(
              padding: const EdgeInsets.symmetric(horizontal: 12, vertical: 8),
              decoration: BoxDecoration(
                color: warning.soft,
                borderRadius: BorderRadius.circular(DesktopRadius.md),
                border: Border.all(color: warning.border),
              ),
              child: Row(
                children: [
                  DesktopIcon(
                    DesktopGlyph.shieldCheck,
                    size: 14,
                    color: warning.foreground,
                  ),
                  const SizedBox(width: 8),
                  Expanded(
                    child: Text(
                      '插件部分能力调用被权限策略拦截，请检查授权设置。',
                      style: DesktopType.caption.copyWith(
                        color: warning.foreground,
                      ),
                    ),
                  ),
                  DesktopButton(
                    kind: DesktopButtonKind.secondary,
                    height: 26,
                    onPressed: widget.onOpenAudit,
                    child: const Text('权限审计'),
                  ),
                ],
              ),
            ),
          ),
      ],
    );
  }

  Widget _buildSkeleton(RcodexDesktopTokens tokens) => Padding(
    padding: const EdgeInsets.all(24),
    child: Column(
      crossAxisAlignment: CrossAxisAlignment.stretch,
      children: [
        Row(
          children: [
            const DesktopSpinner(size: 14),
            const SizedBox(width: 8),
            Text(
              '正在安全沙箱中加载「${widget.panel.title}」…',
              style: DesktopType.caption.copyWith(color: tokens.textMuted),
            ),
          ],
        ),
        const SizedBox(height: 14),
        const DesktopSkeleton(width: 240, height: 28),
        const SizedBox(height: 12),
        const Expanded(
          child: DesktopSkeleton(width: double.infinity, height: 280),
        ),
      ],
    ),
  );
}
