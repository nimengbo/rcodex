import 'dart:async';

import 'package:flutter/material.dart';
import 'package:flutter/services.dart';
import 'package:flutter_svg/flutter_svg.dart';
import 'package:rcodex_protocol/models/board_pairing.dart';
import 'package:rcodex_ui_kit/rcodex_ui_kit.dart';

import '../../gateway/desktop_data.dart';
import '../../gateway/desktop_gateway.dart';
import '../../platform/desktop_window.dart';
import '../../shell/desktop_space_dialogs.dart';
import '../desktop_view_parts.dart';
import 'system_gateway_extras.dart';

/// 1:1 复刻 Console `系统管理 -> 连接与终端` 并融合方案 1 收口：
/// - 本地模式隐藏底层端口/Gateway 启停，改展示本机工作区状态 +「允许移动端/局域网访问本机」开关
/// - 远程模式展示远程连接信息与「切换回本机工作区」入口
/// - 兼容 `连接已有 Gateway` 高级入口、`DesktopWindow` 偏好、Relay 开关、二维码与 ESP32 小看板绑定
final class SystemConnectionSection extends StatefulWidget {
  const SystemConnectionSection({
    super.key,
    required this.worker,
    required this.data,
    required this.gateway,
    required this.busy,
    required this.extras,
    required this.window,
    required this.onAttachLegacy,
    required this.onCopyAddress,
    required this.onShowConnectionLog,
    required this.onSwitchSectionNodes,
  });

  final DesktopWorkerState worker;
  final DesktopData? data;
  final DesktopGateway? gateway;
  final bool busy;
  final SystemGatewayExtras extras;
  final DesktopWindow? window;
  final VoidCallback onAttachLegacy;
  final VoidCallback onCopyAddress;
  final VoidCallback onShowConnectionLog;
  final VoidCallback onSwitchSectionNodes;

  @override
  State<SystemConnectionSection> createState() =>
      _SystemConnectionSectionState();
}

class _SystemConnectionSectionState extends State<SystemConnectionSection> {
  SystemConnectionSnapshot? _conn;
  SystemRelaySnapshot? _relay;
  List<SystemBoardDevice> _boards = const [];
  bool _togglingRelay = false;
  bool _pairingBoard = false;
  bool _applyingAccess = false;
  bool _showSecrets = false;
  bool _accessDirty = false;
  String? _accessError;
  String? _lastPairingCode;

  final _boardIdController = TextEditingController();
  final _boardNameController = TextEditingController();
  final _fixedPortController = TextEditingController();
  final _tokenController = TextEditingController();
  final _usernameController = TextEditingController();
  final _passwordController = TextEditingController();

  @override
  void initState() {
    super.initState();
    _syncAccessControllers(force: true);
    unawaited(_load());
  }

  @override
  void didUpdateWidget(covariant SystemConnectionSection oldWidget) {
    super.didUpdateWidget(oldWidget);
    if (!identical(oldWidget.gateway, widget.gateway) || !_accessDirty) {
      _syncAccessControllers(force: !identical(oldWidget.gateway, widget.gateway));
    }
    if (!identical(oldWidget.data, widget.data)) unawaited(_load());
  }

  @override
  void dispose() {
    _boardIdController.dispose();
    _boardNameController.dispose();
    _fixedPortController.dispose();
    _tokenController.dispose();
    _usernameController.dispose();
    _passwordController.dispose();
    super.dispose();
  }

  void _syncAccessControllers({bool force = false}) {
    final gw = widget.gateway;
    if (gw == null) return;
    if (!force && _accessDirty) return;
    final portText = gw.fixedPort > 0 ? '${gw.fixedPort}' : '';
    if (_fixedPortController.text != portText) {
      _fixedPortController.text = portText;
    }
    if (_tokenController.text != gw.localSharedToken) {
      _tokenController.text = gw.localSharedToken;
    }
    if (_usernameController.text != gw.localAuthUsername) {
      _usernameController.text = gw.localAuthUsername;
    }
    if (_passwordController.text != gw.localAuthPassword) {
      _passwordController.text = gw.localAuthPassword;
    }
    _accessDirty = false;
  }

  Future<void> _load() async {
    final data = widget.data;
    if (data == null) return;
    try {
      final results = await Future.wait([
        widget.extras
            .fetchConnection(data.endpoint)
            .catchError((Object _) => const SystemConnectionSnapshot()),
        widget.extras
            .fetchRelay(data.endpoint)
            .catchError((Object _) => const SystemRelaySnapshot()),
        widget.extras
            .listBoards(data.endpoint)
            .catchError((Object _) => const <SystemBoardDevice>[]),
      ]);
      if (!mounted) return;
      setState(() {
        _conn = results[0] as SystemConnectionSnapshot;
        _relay = results[1] as SystemRelaySnapshot;
        _boards = results[2] as List<SystemBoardDevice>;
      });
    } catch (_) {}
  }

  Future<void> _toggleLanShare(bool enabled) async {
    final gw = widget.gateway;
    if (gw == null) return;
    setState(() => _accessError = null);
    final ok = await gw.setLocalLanShare(enabled: enabled);
    if (!mounted) return;
    final err = ok ? null : (gw.lastConnectionError ?? '切换局域网共享开关失败');
    setState(() => _accessError = err);
    desktopToast(
      context,
      ok
          ? (enabled ? '已开启移动端与局域网访问（监听 0.0.0.0）' : '已切换为仅本机回环监听（127.0.0.1）')
          : err!,
      tone: ok ? DesktopTone.success : DesktopTone.danger,
    );
    if (ok) await _load();
  }

  Future<void> _applyLocalAccess() async {
    final gw = widget.gateway;
    if (gw == null || _applyingAccess) return;
    final rawPort = _fixedPortController.text.trim();
    final int parsedPort;
    if (rawPort.isEmpty) {
      parsedPort = 0;
    } else {
      final value = int.tryParse(rawPort);
      if (value == null || value < 0 || value > 65535) {
        const msg = '固定端口须为 1~65535 之间的整数（留空或填 0 表示自动分配）';
        setState(() => _accessError = msg);
        desktopToast(context, msg, tone: DesktopTone.danger);
        return;
      }
      parsedPort = value;
    }
    setState(() {
      _applyingAccess = true;
      _accessError = null;
    });
    final ok = await gw.updateLocalWorkerAccess(
      fixedPort: parsedPort,
      sharedToken: _tokenController.text.trim(),
      authUsername: _usernameController.text.trim(),
      authPassword: _passwordController.text.trim(),
    );
    if (!mounted) return;
    setState(() {
      _applyingAccess = false;
      if (ok) {
        _accessDirty = false;
        _accessError = null;
      } else {
        _accessError = gw.lastConnectionError ?? '应用工作区端口与凭据失败';
      }
    });
    _syncAccessControllers(force: ok);
    desktopToast(
      context,
      ok ? '已保存并应用本机工作区端口与凭据设置' : (_accessError ?? '应用失败'),
      tone: ok ? DesktopTone.success : DesktopTone.danger,
    );
    if (ok) await _load();
  }

  Future<void> _resetLocalAccess() async {
    final gw = widget.gateway;
    if (gw == null || _applyingAccess) return;
    setState(() {
      _applyingAccess = true;
      _accessError = null;
    });
    final ok = await gw.updateLocalWorkerAccess(
      fixedPort: 0,
      sharedToken: '',
      authUsername: '',
      authPassword: '',
    );
    if (!mounted) return;
    setState(() {
      _applyingAccess = false;
      if (ok) {
        _accessDirty = false;
        _accessError = null;
      } else {
        _accessError = gw.lastConnectionError ?? '恢复自动随机配置失败';
      }
    });
    _syncAccessControllers(force: ok);
    desktopToast(
      context,
      ok ? '已恢复随机端口与自动凭据' : (_accessError ?? '恢复失败'),
      tone: ok ? DesktopTone.success : DesktopTone.danger,
    );
    if (ok) await _load();
  }

  void _generateRandomToken() {
    setState(() {
      _tokenController.text = DesktopGateway.generateSecretToken();
      _accessDirty = true;
      _showSecrets = true;
    });
  }

  void _copyFrpSnippet(int port) {
    final snippet =
        '[[proxies]]\n'
        'name = "rcodex-gateway"\n'
        'type = "tcp"\n'
        'localIP = "127.0.0.1"\n'
        'localPort = $port\n'
        'remotePort = $port';
    Clipboard.setData(ClipboardData(text: snippet));
    desktopToast(context, '已复制 frpc.toml 穿透配置模板（127.0.0.1:$port）');
  }

  Future<void> _toggleRelay(bool enabled) async {
    final data = widget.data;
    if (data == null || _togglingRelay) return;
    setState(() => _togglingRelay = true);
    try {
      final next = await widget.extras.updateRelay(data.endpoint, enabled);
      if (mounted) {
        setState(() {
          _relay = next;
          _togglingRelay = false;
        });
      }
    } catch (error) {
      if (mounted) {
        setState(() => _togglingRelay = false);
        desktopToast(context, '$error');
      }
    }
  }

  Future<void> _pairBoard() async {
    final data = widget.data;
    final boardId = _boardIdController.text.trim();
    if (data == null || boardId.isEmpty || _pairingBoard) return;
    setState(() => _pairingBoard = true);
    try {
      final result = await data.api.createBoardPairing(
        data.endpoint,
        BoardPairingPayload(
          boardId: boardId,
          boardUrl: '',
          name: _boardNameController.text.trim().isEmpty
              ? null
              : _boardNameController.text.trim(),
        ),
      );
      if (!mounted) return;
      _boardIdController.clear();
      _boardNameController.clear();
      setState(() {
        _lastPairingCode = result.token;
        _pairingBoard = false;
      });
      await _load();
    } catch (error) {
      if (mounted) {
        setState(() => _pairingBoard = false);
        desktopToast(context, '$error');
      }
    }
  }

  Future<void> _revokeBoard(SystemBoardDevice device) async {
    final data = widget.data;
    if (data == null) return;
    final ok = await desktopConfirm(
      context,
      '撤销小看板绑定',
      '将取消「${device.name.isNotEmpty ? device.name : device.boardId}」的访问令牌。',
      '确认撤销',
    );
    if (!ok || !mounted) return;
    await widget.extras.revokeBoard(data.endpoint, device.boardId);
    await _load();
  }

  @override
  Widget build(BuildContext context) {
    final tokens = RcodexDesktopTokens.of(context);
    final danger = tokens.semantic(DesktopTone.danger);
    final state = widget.worker;
    final gw = widget.gateway;
    final window = widget.window;
    final lanEnabled = gw?.allowLanShare ?? state.lanShareEnabled;
    final listenIp = lanEnabled ? '0.0.0.0' : '127.0.0.1';
    final activePort = state.address?.hasPort == true
        ? state.address!.port
        : null;
    final parsedInputPort = int.tryParse(_fixedPortController.text.trim());
    final frpTargetPort = (parsedInputPort != null && parsedInputPort > 0)
        ? parsedInputPort
        : (gw != null && gw.fixedPort > 0 ? gw.fixedPort : activePort);
    final accessBusy = widget.busy || _applyingAccess;
    final hasCustomLocalAccess =
        gw != null &&
        (gw.fixedPort > 0 ||
            gw.localSharedToken.isNotEmpty ||
            gw.localAuthUsername.isNotEmpty ||
            gw.localAuthPassword.isNotEmpty);

    return Column(
      crossAxisAlignment: CrossAxisAlignment.stretch,
      children: [
        DesktopCard(
          padding: const EdgeInsets.all(16),
          child: Column(
            crossAxisAlignment: CrossAxisAlignment.start,
            children: [
              Row(
                children: [
                  Expanded(
                    child: Text(
                      state.isRemote ? '远程 Gateway 连接中' : '工作区运行与共享控制',
                      style: DesktopType.title,
                    ),
                  ),
                  DesktopBadge(state.label, tone: state.tone),
                ],
              ),
              const SizedBox(height: 8),
              if (state.isRemote) ...[
                SelectableText(
                  state.address?.toString() ?? state.remoteHostLabel,
                  style: DesktopType.code,
                ),
                const SizedBox(height: 6),
                Text(
                  '远程模式下用量统计来自远端服务，工作区文件按只读/下载流程处理。',
                  style: DesktopType.caption.copyWith(color: tokens.textMuted),
                ),
              ] else ...[
                Text(
                  state.connected && activePort != null
                      ? '本机工作区运行中（当前监听 $listenIp:$activePort，可直供本机或 frp 回环转发）。'
                      : '启动本机工作区或接入外部服务。',
                  style: DesktopType.caption.copyWith(color: tokens.textMuted),
                ),
                if (state.connected && activePort != null) ...[
                  const SizedBox(height: 8),
                  Row(
                    children: [
                      Expanded(
                        child: SelectableText(
                          '127.0.0.1:$activePort',
                          style: DesktopType.code.copyWith(fontSize: 12),
                        ),
                      ),
                      DesktopButton(
                        height: 24,
                        kind: DesktopButtonKind.secondary,
                        onPressed: () {
                          Clipboard.setData(
                            ClipboardData(text: 'http://127.0.0.1:$activePort'),
                          );
                          desktopToast(context, '已复制本机回环地址');
                        },
                        child: const Text('复制回环地址'),
                      ),
                    ],
                  ),
                ],
              ],
              const SizedBox(height: 12),
              Row(
                children: [
                  Expanded(
                    child: Column(
                      crossAxisAlignment: CrossAxisAlignment.start,
                      children: [
                        const Text('允许移动端 / 局域网访问本机', style: DesktopType.ui),
                        Text(
                          '关闭时仅监听 127.0.0.1（推荐本机与 frp 穿透使用）；开启后额外监听 0.0.0.0 允许局域网扫码直连。',
                          style: DesktopType.micro.copyWith(
                            color: tokens.textMuted,
                          ),
                        ),
                      ],
                    ),
                  ),
                  DesktopSwitch(
                    value: lanEnabled,
                    onChanged: (accessBusy || gw == null || state.isRemote)
                        ? null
                        : _toggleLanShare,
                  ),
                ],
              ),
              if (!state.isRemote && gw != null) ...[
                Padding(
                  padding: const EdgeInsets.symmetric(vertical: 14),
                  child: Divider(color: tokens.drawerHairline, height: 1),
                ),
                const Text('固定端口与持久化凭据（frp / 外部穿透）', style: DesktopType.ui),
                const SizedBox(height: 4),
                Text(
                  '为内置工作区设置固定回环端口与固定登录凭据后，重启仍保持不变，便于 frpc 持久转发 127.0.0.1；若固定端口已被占用将直接提示冲突。',
                  style: DesktopType.micro.copyWith(color: tokens.textMuted),
                ),
                const SizedBox(height: 12),
                LayoutBuilder(
                  builder: (context, constraints) {
                    final compact = constraints.maxWidth < 560;
                    final fieldWidth = compact
                        ? constraints.maxWidth
                        : (constraints.maxWidth - 20) / 3;
                    return Wrap(
                      spacing: 10,
                      runSpacing: 10,
                      children: [
                        SizedBox(
                          width: fieldWidth,
                          child: DesktopFormField(
                            label: '固定端口（可选）',
                            child: DesktopTextInput(
                              controller: _fixedPortController,
                              enabled: !accessBusy,
                              hintText: '留空/0 自动，如 18787',
                              onChanged: (_) =>
                                  setState(() => _accessDirty = true),
                            ),
                          ),
                        ),
                        SizedBox(
                          width: fieldWidth,
                          child: DesktopFormField(
                            label: '固定用户名（可选）',
                            child: DesktopTextInput(
                              controller: _usernameController,
                              enabled: !accessBusy,
                              hintText: '留空每次自动生成',
                              onChanged: (_) =>
                                  setState(() => _accessDirty = true),
                            ),
                          ),
                        ),
                        SizedBox(
                          width: fieldWidth,
                          child: DesktopFormField(
                            label: '固定密码（可选）',
                            child: DesktopTextInput(
                              controller: _passwordController,
                              enabled: !accessBusy,
                              obscureText: !_showSecrets,
                              hintText: '供网页/App 登录',
                              onChanged: (_) =>
                                  setState(() => _accessDirty = true),
                            ),
                          ),
                        ),
                      ],
                    );
                  },
                ),
                const SizedBox(height: 10),
                DesktopFormField(
                  label: '固定访问 Token（推荐用于 frp / 长期连接）',
                  child: Row(
                    children: [
                      Expanded(
                        child: DesktopTextInput(
                          controller: _tokenController,
                          enabled: !accessBusy,
                          obscureText: !_showSecrets,
                          hintText: '留空则每次重启自动生成随机 Token',
                          onChanged: (_) => setState(() => _accessDirty = true),
                        ),
                      ),
                      const SizedBox(width: 6),
                      DesktopButton(
                        height: 32,
                        kind: DesktopButtonKind.secondary,
                        tooltip: _showSecrets ? '隐藏密钥' : '显示密钥',
                        onPressed: accessBusy
                            ? null
                            : () => setState(() => _showSecrets = !_showSecrets),
                        child: DesktopIcon(
                          _showSecrets ? DesktopGlyph.eyeOff : DesktopGlyph.key,
                          size: 13,
                          color: tokens.textMuted,
                        ),
                      ),
                      const SizedBox(width: 6),
                      DesktopButton(
                        height: 32,
                        kind: DesktopButtonKind.secondary,
                        onPressed: accessBusy ? null : _generateRandomToken,
                        child: const Text('随机生成'),
                      ),
                      const SizedBox(width: 6),
                      DesktopButton(
                        height: 32,
                        kind: DesktopButtonKind.secondary,
                        onPressed: () {
                          final value = _tokenController.text.trim().isNotEmpty
                              ? _tokenController.text.trim()
                              : (gw.activeEndpointToken ?? '');
                          if (value.isEmpty) {
                            desktopToast(context, '当前暂无可复制的 Token');
                            return;
                          }
                          Clipboard.setData(ClipboardData(text: value));
                          desktopToast(context, '已复制访问 Token');
                        },
                        child: const Text('复制'),
                      ),
                    ],
                  ),
                ),
                if (_accessError != null) ...[
                  const SizedBox(height: 10),
                  Container(
                    padding: const EdgeInsets.symmetric(
                      horizontal: 10,
                      vertical: 8,
                    ),
                    decoration: BoxDecoration(
                      color: danger.soft,
                      borderRadius: BorderRadius.circular(DesktopRadius.md),
                      border: Border.all(color: danger.border),
                    ),
                    child: Text(
                      _accessError!,
                      style: DesktopType.caption.copyWith(
                        color: danger.foreground,
                      ),
                    ),
                  ),
                ],
                const SizedBox(height: 12),
                Wrap(
                  spacing: 8,
                  runSpacing: 8,
                  children: [
                    DesktopButton(
                      kind: DesktopButtonKind.primary,
                      height: 30,
                      onPressed: accessBusy ? null : _applyLocalAccess,
                      child: Text(_applyingAccess ? '正在应用…' : '保存并应用'),
                    ),
                    if (hasCustomLocalAccess)
                      DesktopButton(
                        kind: DesktopButtonKind.secondary,
                        height: 30,
                        onPressed: accessBusy ? null : _resetLocalAccess,
                        child: const Text('恢复随机配置'),
                      ),
                    if (frpTargetPort != null)
                      DesktopButton(
                        kind: DesktopButtonKind.secondary,
                        height: 30,
                        onPressed: () => _copyFrpSnippet(frpTargetPort),
                        child: const Text('复制 frpc 配置'),
                      ),
                  ],
                ),
              ],
              const SizedBox(height: 12),
              Wrap(
                spacing: 8,
                runSpacing: 8,
                children: [
                  if (state.isRemote && gw != null)
                    DesktopButton(
                      kind: DesktopButtonKind.primary,
                      onPressed: widget.busy
                          ? null
                          : () => unawaited(gw.switchToLocalWorker()),
                      child: const Text('切换回本机工作区'),
                    ),
                  if (gw != null)
                    DesktopButton(
                      kind: DesktopButtonKind.secondary,
                      onPressed: () =>
                          unawaited(showManageSpacesDialog(context, gateway: gw)),
                      child: const Text('管理空间…'),
                    )
                  else
                    DesktopButton(
                      kind: DesktopButtonKind.secondary,
                      onPressed: widget.onSwitchSectionNodes,
                      child: const Text('管理远程主机'),
                    ),
                  if (!state.hasActiveConnection)
                    DesktopButton(
                      kind: DesktopButtonKind.secondary,
                      onPressed: widget.busy ? null : widget.onAttachLegacy,
                      child: const Text('连接已有服务'),
                    ),
                  if (state.isRemote && state.address != null)
                    DesktopButton(
                      onPressed: widget.onCopyAddress,
                      child: const Text('复制远程地址'),
                    ),
                  DesktopButton(
                    onPressed: widget.onShowConnectionLog,
                    child: const Text('连接记录'),
                  ),
                ],
              ),
            ],
          ),
        ),
        if (window != null) ...[
          const SizedBox(height: 16),
          DesktopCard(
            padding: const EdgeInsets.all(16),
            child: Column(
              crossAxisAlignment: CrossAxisAlignment.start,
              children: [
                const Text('桌面启动偏好', style: DesktopType.title),
                const SizedBox(height: 12),
                Row(
                  children: [
                    const Expanded(child: Text('关闭窗口时保持后台托盘常驻')),
                    DesktopSwitch(
                      value: window.keepInTray,
                      onChanged: window.setKeepInTray,
                    ),
                  ],
                ),
                const SizedBox(height: 12),
                Row(
                  children: [
                    Expanded(child: Text('登录系统时自动启动 $desktopAppName')),
                    DesktopSwitch(
                      value: window.openAtLogin,
                      onChanged: (_) async {
                        final ok = await window.toggleOpenAtLogin();
                        if (!mounted) return;
                        if (!ok) {
                          desktopToast(this.context, '无法更新登录启动设置。');
                        }
                      },
                    ),
                  ],
                ),
              ],
            ),
          ),
        ],
        if (widget.data != null) ...[
          const SizedBox(height: 16),
          _buildRelayAndLanCard(tokens),
          const SizedBox(height: 16),
          _buildQrCards(tokens),
          const SizedBox(height: 16),
          _buildBoardsCard(tokens),
        ],
      ],
    );
  }

  Widget _buildRelayAndLanCard(RcodexDesktopTokens tokens) {
    final relay = _relay;
    final conn = _conn;
    return DesktopCard(
      padding: const EdgeInsets.all(16),
      child: Column(
        crossAxisAlignment: CrossAxisAlignment.start,
        children: [
          Row(
            children: [
              const Text('公网中继（Relay）与局域网入口', style: DesktopType.title),
              const Spacer(),
              if (relay != null)
                DesktopBadge(
                  relay.connectionState == 'connected'
                      ? '已在线'
                      : relay.enabled
                      ? '连接中'
                      : '未开启',
                  tone: relay.connectionState == 'connected'
                      ? DesktopTone.success
                      : DesktopTone.neutral,
                ),
              if (relay?.configured == true) ...[
                const SizedBox(width: 8),
                DesktopSwitch(
                  value: relay!.enabled,
                  onChanged: _togglingRelay ? null : _toggleRelay,
                ),
              ],
            ],
          ),
          if (relay?.publicBaseUrl?.isNotEmpty == true) ...[
            const SizedBox(height: 8),
            Row(
              children: [
                Expanded(
                  child: SelectableText(
                    relay!.publicBaseUrl!,
                    style: DesktopType.code.copyWith(fontSize: 12),
                  ),
                ),
                DesktopButton(
                  height: 24,
                  onPressed: () {
                    Clipboard.setData(
                      ClipboardData(text: relay.publicBaseUrl!),
                    );
                    desktopToast(context, '已复制公网中继地址');
                  },
                  child: const Text('复制'),
                ),
              ],
            ),
          ],
          if (conn?.e2eeEnabled == true || relay?.e2eeEnabled == true) ...[
            const SizedBox(height: 8),
            Wrap(
              spacing: 8,
              children: [
                const DesktopBadge('端到端加密已启用', tone: DesktopTone.success),
                if ((conn?.safetyNumber ?? relay?.e2eeSafetyNumber) != null)
                  Text(
                    '安全码：${conn?.safetyNumber ?? relay?.e2eeSafetyNumber}',
                    style: DesktopType.code.copyWith(fontSize: 12),
                  ),
              ],
            ),
          ],
          if (conn != null && conn.lanUrls.isNotEmpty) ...[
            const SizedBox(height: 10),
            Text(
              '局域网访问地址',
              style: DesktopType.micro.copyWith(color: tokens.textMuted),
            ),
            const SizedBox(height: 4),
            for (final url in conn.lanUrls.take(6))
              Padding(
                padding: const EdgeInsets.only(bottom: 4),
                child: Row(
                  children: [
                    Expanded(
                      child: SelectableText(
                        url,
                        style: DesktopType.code.copyWith(fontSize: 12),
                      ),
                    ),
                    DesktopButton(
                      height: 24,
                      onPressed: () {
                        Clipboard.setData(ClipboardData(text: url));
                        desktopToast(context, '已复制地址');
                      },
                      child: const Text('复制'),
                    ),
                  ],
                ),
              ),
          ],
        ],
      ),
    );
  }

  Widget _buildQrCards(RcodexDesktopTokens tokens) {
    final conn = _conn;
    final items = <(String title, String subtitle, String? svg)>[
      ('移动端扫码连接', '打开 rCodex App 扫一扫配对', conn?.gatewayConnectSvg),
      ('Android 客户端', '下载 APK', conn?.androidApkSvg),
      ('iOS 客户端', '下载 IPA', conn?.iosIpaSvg),
    ];
    if (items.every((e) => e.$3 == null)) return const SizedBox.shrink();

    return DesktopCard(
      padding: const EdgeInsets.all(16),
      child: Column(
        crossAxisAlignment: CrossAxisAlignment.start,
        children: [
          const Text('移动端扫码接入与下载', style: DesktopType.title),
          const SizedBox(height: 12),
          Wrap(
            spacing: 12,
            runSpacing: 12,
            children: [
              for (final (title, subtitle, svg) in items)
                if (svg != null)
                  Container(
                    width: 170,
                    padding: const EdgeInsets.all(10),
                    decoration: BoxDecoration(
                      color: tokens.muted.withValues(alpha: 0.35),
                      borderRadius: BorderRadius.circular(DesktopRadius.lg),
                    ),
                    child: Column(
                      children: [
                        Container(
                          width: 124,
                          height: 124,
                          color: Colors.white,
                          padding: const EdgeInsets.all(6),
                          child: SvgPicture.string(svg),
                        ),
                        const SizedBox(height: 8),
                        Text(title, style: DesktopType.caption),
                        Text(
                          subtitle,
                          style: DesktopType.micro.copyWith(
                            color: tokens.textMuted,
                          ),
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

  Widget _buildBoardsCard(RcodexDesktopTokens tokens) {
    return DesktopCard(
      padding: const EdgeInsets.all(16),
      child: Column(
        crossAxisAlignment: CrossAxisAlignment.start,
        children: [
          Text('ESP32 桌面小看板（${_boards.length}）', style: DesktopType.title),
          const SizedBox(height: 10),
          for (final device in _boards) ...[
            Row(
              children: [
                Expanded(
                  child: Column(
                    crossAxisAlignment: CrossAxisAlignment.start,
                    children: [
                      Text(
                        device.name.isNotEmpty ? device.name : device.boardId,
                        style: DesktopType.ui,
                      ),
                      if (device.boardUrl.isNotEmpty)
                        Text(
                          device.boardUrl,
                          style: DesktopType.code.copyWith(
                            fontSize: 11,
                            color: tokens.textMuted,
                          ),
                        ),
                    ],
                  ),
                ),
                DesktopButton(
                  height: 26,
                  kind: DesktopButtonKind.danger,
                  onPressed: () => _revokeBoard(device),
                  child: const Text('撤销绑定'),
                ),
              ],
            ),
            const SizedBox(height: 8),
          ],
          Wrap(
            spacing: 8,
            runSpacing: 8,
            crossAxisAlignment: WrapCrossAlignment.center,
            children: [
              SizedBox(
                width: 220,
                child: TextField(
                  controller: _boardIdController,
                  decoration: const InputDecoration(
                    hintText: '设备 Board ID（如 esp32-desk-01）',
                  ),
                ),
              ),
              SizedBox(
                width: 180,
                child: TextField(
                  controller: _boardNameController,
                  decoration: const InputDecoration(
                    hintText: '设备名称（可选，如 书桌看板）',
                  ),
                ),
              ),
              DesktopButton(
                height: 30,
                kind: DesktopButtonKind.primary,
                onPressed: _pairingBoard ? null : _pairBoard,
                child: Text(_pairingBoard ? '绑定中…' : '绑定新看板'),
              ),
            ],
          ),
          if (_lastPairingCode != null) ...[
            const SizedBox(height: 10),
            Container(
              padding: const EdgeInsets.all(10),
              decoration: BoxDecoration(
                color: tokens.muted.withValues(alpha: 0.4),
                borderRadius: BorderRadius.circular(DesktopRadius.md),
              ),
              child: SelectableText(
                '配对凭证（请妥善配置到设备）：$_lastPairingCode',
                style: DesktopType.code.copyWith(fontSize: 12),
              ),
            ),
          ],
        ],
      ),
    );
  }
}
