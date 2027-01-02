import 'dart:async';

import 'package:flutter/material.dart';
import 'package:rcodex_protocol/models/agent_provider_config.dart';
import 'package:rcodex_protocol/models/auth_config.dart';
import 'package:rcodex_protocol/services/gateway_api.dart';
import 'package:rcodex_ui_kit/rcodex_ui_kit.dart';
import 'package:url_launcher/url_launcher.dart';

import '../desktop_view_parts.dart';
import 'provider_gateway_extras.dart';
import 'provider_presets_catalog.dart';

/// 1:1 复刻 Console `OfficialCodexAccountPanel`（多账号、备注、切换、OAuth 轮询、删除槽位）。
final class OfficialCodexAccountPanel extends StatefulWidget {
  const OfficialCodexAccountPanel({
    super.key,
    required this.api,
    required this.extras,
    required this.endpoint,
    required this.providerId,
  });

  final GatewayApi api;
  final ProviderGatewayExtras extras;
  final AuthConfig endpoint;
  final String providerId;

  @override
  State<OfficialCodexAccountPanel> createState() =>
      _OfficialCodexAccountPanelState();
}

class _OfficialCodexAccountPanelState extends State<OfficialCodexAccountPanel> {
  Map<String, dynamic>? _data;
  bool _loading = true;
  bool _busy = false;
  String? _error;
  String? _editingAccountId;
  final _labelController = TextEditingController();
  Timer? _pollTimer;

  @override
  void initState() {
    super.initState();
    unawaited(_refresh());
  }

  @override
  void dispose() {
    _pollTimer?.cancel();
    _labelController.dispose();
    super.dispose();
  }

  void _syncPolling(Map<String, dynamic>? data) {
    _pollTimer?.cancel();
    final pending = data?['pendingLogin'];
    if (pending is Map && pending['loginId'] != null) {
      _pollTimer = Timer.periodic(
        const Duration(seconds: 3),
        (_) => unawaited(_refresh(silent: true)),
      );
    }
  }

  Future<void> _refresh({bool silent = false}) async {
    if (!silent) {
      setState(() {
        _loading = true;
        _error = null;
      });
    }
    try {
      final res = await widget.api.fetchOfficialCodexAccount(
        widget.endpoint,
        widget.providerId,
      );
      if (!mounted) return;
      _syncPolling(res);
      setState(() {
        _data = res;
        _loading = false;
      });
    } catch (error) {
      if (!mounted) return;
      setState(() {
        _error = '$error';
        _loading = false;
      });
    }
  }

  Future<void> _runMutation(Future<void> Function() action) async {
    if (_busy) return;
    setState(() {
      _busy = true;
      _error = null;
    });
    try {
      await action();
      await _refresh(silent: true);
    } catch (error) {
      if (mounted) desktopToast(context, '$error');
    } finally {
      if (mounted) setState(() => _busy = false);
    }
  }

  Future<void> _openAuthUrl(String rawUrl) async {
    final uri = Uri.tryParse(rawUrl.trim());
    if (uri == null ||
        uri.scheme != 'https' ||
        uri.host != 'auth.openai.com') {
      desktopToast(context, '仅支持打开 https://auth.openai.com 官方授权页面。');
      return;
    }
    await launchUrl(uri, mode: LaunchMode.externalApplication);
  }

  @override
  Widget build(BuildContext context) {
    final tokens = RcodexDesktopTokens.of(context);
    if (_loading && _data == null) {
      return const DesktopLoading(rows: 2);
    }
    if (_error != null && _data == null) {
      return DesktopEmpty(
        '读取 ChatGPT 官方账号失败：$_error',
        action: DesktopButton(
          onPressed: _refresh,
          child: const Text('重试'),
        ),
      );
    }
    final data = _data ?? const <String, dynamic>{};
    final accounts = ((data['accounts'] as List?) ?? const [])
        .whereType<Map>()
        .map((e) => e.cast<String, dynamic>())
        .toList(growable: false);
    final loggedInCount = accounts.where((a) => a['loggedIn'] == true).length;
    final pendingLogin = data['pendingLogin'] is Map
        ? (data['pendingLogin'] as Map).cast<String, dynamic>()
        : null;

    return DesktopFormSection(
      title: 'ChatGPT 官方账号（$loggedInCount/${accounts.length} 已登录）',
      child: Column(
        crossAxisAlignment: CrossAxisAlignment.stretch,
        children: [
          Wrap(
            spacing: 8,
            runSpacing: 6,
            children: [
              DesktopButton(
                height: 28,
                kind: DesktopButtonKind.primary,
                onPressed: _busy
                    ? null
                    : () => _runMutation(() async {
                        await widget.api.startOfficialCodexLogin(
                          widget.endpoint,
                          widget.providerId,
                        );
                      }),
                child: Text(accounts.isEmpty ? '登录官方账号' : '新增账号'),
              ),
              DesktopButton(
                height: 28,
                kind: DesktopButtonKind.secondary,
                onPressed: _busy ? null : _refresh,
                child: const Text('刷新状态'),
              ),
              if (loggedInCount > 0)
                DesktopButton(
                  height: 28,
                  kind: DesktopButtonKind.danger,
                  onPressed: _busy
                      ? null
                      : () async {
                          final ok = await desktopConfirm(
                            context,
                            '退出当前账号？',
                            '退出后需重新完成 ChatGPT 登录才能继续使用。',
                            '退出账号',
                          );
                          if (!ok) return;
                          await _runMutation(
                            () => widget.api.logoutOfficialCodex(
                              widget.endpoint,
                              widget.providerId,
                            ),
                          );
                        },
                  child: const Text('退出当前账号'),
                ),
            ],
          ),
          if (pendingLogin != null) ...[
            const SizedBox(height: 12),
            DesktopCard(
              padding: const EdgeInsets.all(12),
              child: Column(
                crossAxisAlignment: CrossAxisAlignment.start,
                children: [
                  const Text(
                    '等待浏览器完成授权（每 3 秒自动检测）',
                    style: DesktopType.ui,
                  ),
                  if (pendingLogin['userCode'] != null) ...[
                    const SizedBox(height: 6),
                    SelectableText(
                      '一次性授权码：${pendingLogin['userCode']}',
                      style: DesktopType.code,
                    ),
                  ],
                  const SizedBox(height: 8),
                  Wrap(
                    spacing: 8,
                    children: [
                      if (pendingLogin['authUrl'] != null)
                        DesktopButton(
                          height: 28,
                          kind: DesktopButtonKind.primary,
                          onPressed: () =>
                              _openAuthUrl(pendingLogin['authUrl'].toString()),
                          child: const Text('打开授权页面'),
                        ),
                      DesktopButton(
                        height: 28,
                        onPressed: _busy
                            ? null
                            : () => _runMutation(
                                () => widget.api.cancelOfficialCodexLogin(
                                  widget.endpoint,
                                  widget.providerId,
                                  pendingLogin['loginId']?.toString() ?? '',
                                ),
                              ),
                        child: const Text('取消授权'),
                      ),
                    ],
                  ),
                ],
              ),
            ),
          ],
          const SizedBox(height: 12),
          if (accounts.isEmpty)
            Text(
              '当前尚未登录 ChatGPT 官方账号，点击上方按钮发起授权登录。',
              style: DesktopType.caption.copyWith(color: tokens.textMuted),
            )
          else
            for (final item in accounts) ...[
              _buildAccountRow(tokens, item),
              const SizedBox(height: 8),
            ],
        ],
      ),
    );
  }

  Widget _buildAccountRow(
    RcodexDesktopTokens tokens,
    Map<String, dynamic> item,
  ) {
    final id = item['id']?.toString() ?? '';
    final isActive = item['isActive'] == true;
    final loggedIn = item['loggedIn'] == true;
    final editing = _editingAccountId == id;
    final priority = item['priority'] is int ? item['priority'] as int : null;

    return DesktopCard(
      padding: const EdgeInsets.all(12),
      borderColor: isActive ? tokens.semantic(DesktopTone.info).base : null,
      child: Column(
        crossAxisAlignment: CrossAxisAlignment.start,
        children: [
          Row(
            children: [
              Expanded(
                child: Text(
                  item['label']?.toString().isNotEmpty == true
                      ? item['label'].toString()
                      : (item['email']?.toString() ?? id),
                  style: DesktopType.ui.copyWith(fontWeight: FontWeight.w600),
                ),
              ),
              if (isActive)
                const DesktopBadge('当前', tone: DesktopTone.success)
              else
                DesktopBadge(
                  loggedIn ? '已登录' : '未登录',
                  tone: loggedIn ? DesktopTone.info : DesktopTone.neutral,
                ),
            ],
          ),
          if (item['email'] != null)
            Padding(
              padding: const EdgeInsets.only(top: 4),
              child: Text(
                item['email'].toString(),
                style: DesktopType.caption.copyWith(color: tokens.textMuted),
              ),
            ),
          if (editing) ...[
            const SizedBox(height: 8),
            Row(
              children: [
                Expanded(
                  child: SizedBox(
                    height: 30,
                    child: TextField(
                      controller: _labelController,
                      maxLength: 64,
                      decoration: const InputDecoration(
                        hintText: '输入账号备注（最多 64 字）',
                        counterText: '',
                        contentPadding: EdgeInsets.symmetric(
                          horizontal: 8,
                          vertical: 4,
                        ),
                      ),
                    ),
                  ),
                ),
                const SizedBox(width: 6),
                DesktopButton(
                  height: 26,
                  kind: DesktopButtonKind.primary,
                  onPressed: _busy
                      ? null
                      : () => _runMutation(() async {
                          await widget.extras.mutateCodexAccount(
                            widget.endpoint,
                            widget.providerId,
                            'label',
                            body: {
                              'accountId': id,
                              'accountLabel': _labelController.text.trim(),
                            },
                          );
                          if (mounted) {
                            setState(() => _editingAccountId = null);
                          }
                        }),
                  child: const Text('保存'),
                ),
                const SizedBox(width: 4),
                DesktopButton(
                  height: 26,
                  onPressed: () => setState(() => _editingAccountId = null),
                  child: const Text('取消'),
                ),
              ],
            ),
          ] else ...[
            const SizedBox(height: 8),
            Wrap(
              spacing: 6,
              runSpacing: 6,
              children: [
                DesktopButton(
                  height: 26,
                  onPressed: _busy
                      ? null
                      : () {
                          _labelController.text =
                              item['label']?.toString() ?? '';
                          setState(() => _editingAccountId = id);
                        },
                  child: const Text('编辑备注'),
                ),
                Row(
                  mainAxisSize: MainAxisSize.min,
                  children: [
                    const Text('切号优先级', style: TextStyle(fontSize: 12)),
                    const SizedBox(width: 6),
                    DropdownButton<String>(
                      isDense: true,
                      value: priority?.toString() ?? '',
                      items: [
                        const DropdownMenuItem(value: '0', child: Text('优先')),
                        const DropdownMenuItem(value: '', child: Text('默认')),
                        if (priority != null &&
                            priority != 0 &&
                            priority != 1000)
                          DropdownMenuItem(
                            value: '$priority',
                            child: Text('$priority'),
                          ),
                        const DropdownMenuItem(
                          value: '1000',
                          child: Text('置底'),
                        ),
                      ],
                      onChanged: _busy
                          ? null
                          : (value) {
                              if (value == null) return;
                              _runMutation(
                                () => widget.extras.mutateCodexAccount(
                                  widget.endpoint,
                                  widget.providerId,
                                  'priority',
                                  body: {
                                    'accountId': id,
                                    'priority': int.tryParse(value),
                                  },
                                ),
                              );
                            },
                    ),
                  ],
                ),
                if (!isActive)
                  DesktopButton(
                    height: 26,
                    kind: DesktopButtonKind.secondary,
                    onPressed: _busy
                        ? null
                        : () => _runMutation(
                            () => widget.extras.mutateCodexAccount(
                              widget.endpoint,
                              widget.providerId,
                              'switch',
                              body: {'accountId': id},
                            ),
                          ),
                    child: const Text('设为当前'),
                  ),
                if (!loggedIn)
                  DesktopButton(
                    height: 26,
                    kind: DesktopButtonKind.secondary,
                    onPressed: _busy
                        ? null
                        : () => _runMutation(
                            () => widget.extras.mutateCodexAccount(
                              widget.endpoint,
                              widget.providerId,
                              'login',
                              body: {'accountId': id},
                            ),
                          ),
                    child: const Text('登录账号'),
                  ),
                DesktopButton(
                  height: 26,
                  kind: DesktopButtonKind.danger,
                  onPressed: _busy
                      ? null
                      : () async {
                          final ok = await desktopConfirm(
                            context,
                            '删除账号槽位？',
                            '将移除该官方账号绑定，不会影响其他槽位。',
                            '删除',
                          );
                          if (!ok) return;
                          await _runMutation(
                            () => widget.extras.mutateCodexAccount(
                              widget.endpoint,
                              widget.providerId,
                              'remove',
                              body: {'accountId': id},
                            ),
                          );
                        },
                  child: const Text('删除账号槽位'),
                ),
              ],
            ),
          ],
        ],
      ),
    );
  }
}

/// 1:1 复刻 Console `AntigravityAccountPanel`（Google 多账号 + 5h/周额度配额条 + OAuth 提交授权码）。
final class AntigravityAccountPanel extends StatefulWidget {
  const AntigravityAccountPanel({
    super.key,
    required this.api,
    required this.endpoint,
    required this.providerId,
  });

  final GatewayApi api;
  final AuthConfig endpoint;
  final String providerId;

  @override
  State<AntigravityAccountPanel> createState() =>
      _AntigravityAccountPanelState();
}

class _AntigravityAccountPanelState extends State<AntigravityAccountPanel> {
  Map<String, dynamic>? _data;
  bool _loading = true;
  bool _busy = false;
  String? _error;
  String? _editingAccountId;
  final _labelController = TextEditingController();
  final _codeController = TextEditingController();
  final _newLabelController = TextEditingController();

  @override
  void initState() {
    super.initState();
    unawaited(_refresh());
  }

  @override
  void dispose() {
    _labelController.dispose();
    _codeController.dispose();
    _newLabelController.dispose();
    super.dispose();
  }

  Future<void> _refresh({bool force = false}) async {
    setState(() {
      _loading = true;
      _error = null;
    });
    try {
      final res = await widget.api.fetchAntigravityAccount(
        widget.endpoint,
        widget.providerId,
        forceRefresh: force,
      );
      if (!mounted) return;
      setState(() {
        _data = res;
        _loading = false;
      });
    } catch (error) {
      if (!mounted) return;
      setState(() {
        _error = '$error';
        _loading = false;
      });
    }
  }

  Future<void> _runMutation(Future<void> Function() action) async {
    if (_busy) return;
    setState(() {
      _busy = true;
      _error = null;
    });
    try {
      await action();
      await _refresh(force: true);
    } catch (error) {
      if (mounted) desktopToast(context, '$error');
    } finally {
      if (mounted) setState(() => _busy = false);
    }
  }

  Future<void> _openGoogleAuthUrl(String rawUrl) async {
    final uri = Uri.tryParse(rawUrl.trim());
    if (uri == null ||
        uri.scheme != 'https' ||
        uri.host != 'accounts.google.com') {
      desktopToast(context, '仅支持打开 https://accounts.google.com 官方授权页面。');
      return;
    }
    await launchUrl(uri, mode: LaunchMode.externalApplication);
  }

  @override
  Widget build(BuildContext context) {
    final tokens = RcodexDesktopTokens.of(context);
    if (_loading && _data == null) {
      return const DesktopLoading(rows: 2);
    }
    if (_error != null && _data == null) {
      return DesktopEmpty(
        '读取 Google / Antigravity 账号失败：$_error',
        action: DesktopButton(
          onPressed: _refresh,
          child: const Text('重试'),
        ),
      );
    }
    final data = _data ?? const <String, dynamic>{};
    final accounts = ((data['accounts'] as List?) ?? const [])
        .whereType<Map>()
        .map((e) => e.cast<String, dynamic>())
        .toList(growable: false);
    final pending = data['pendingLogin'] is Map
        ? (data['pendingLogin'] as Map).cast<String, dynamic>()
        : null;

    return DesktopFormSection(
      title: 'Google / Antigravity 账号',
      child: Column(
        crossAxisAlignment: CrossAxisAlignment.stretch,
        children: [
          Wrap(
            spacing: 8,
            runSpacing: 6,
            children: [
              DesktopButton(
                height: 28,
                kind: DesktopButtonKind.primary,
                onPressed: _busy
                    ? null
                    : () => _runMutation(() async {
                        await widget.api.startAntigravityLogin(
                          widget.endpoint,
                          widget.providerId,
                          mode: accounts.isEmpty ? 'active' : 'add',
                          accountLabel: _newLabelController.text.trim(),
                        );
                      }),
                child: Text(accounts.isEmpty ? '登录 Google 账号' : '新增账号'),
              ),
              DesktopButton(
                height: 28,
                kind: DesktopButtonKind.secondary,
                onPressed: _busy
                    ? null
                    : () => _runMutation(
                        () => widget.api.refreshAntigravityQuotas(
                          widget.endpoint,
                          widget.providerId,
                        ),
                      ),
                child: const Text('刷新全部额度'),
              ),
              DesktopButton(
                height: 28,
                onPressed: _busy ? null : () => _refresh(force: true),
                child: const Text('刷新状态'),
              ),
            ],
          ),
          if (pending != null) ...[
            const SizedBox(height: 12),
            DesktopCard(
              padding: const EdgeInsets.all(12),
              child: Column(
                crossAxisAlignment: CrossAxisAlignment.stretch,
                children: [
                  const Text('完成 Google OAuth 授权', style: DesktopType.ui),
                  const SizedBox(height: 8),
                  if (pending['authUrl'] != null)
                    Align(
                      alignment: Alignment.centerLeft,
                      child: DesktopButton(
                        height: 28,
                        kind: DesktopButtonKind.secondary,
                        onPressed: () =>
                            _openGoogleAuthUrl(pending['authUrl'].toString()),
                        child: const Text('打开 Google 授权页面'),
                      ),
                    ),
                  const SizedBox(height: 8),
                  TextField(
                    controller: _newLabelController,
                    maxLength: 64,
                    decoration: const InputDecoration(
                      labelText: '账号备注（可选）',
                      counterText: '',
                    ),
                  ),
                  const SizedBox(height: 8),
                  TextField(
                    controller: _codeController,
                    style: DesktopType.code.copyWith(fontSize: 12),
                    decoration: const InputDecoration(
                      labelText: '授权码或完整回调链接',
                    ),
                  ),
                  const SizedBox(height: 8),
                  Row(
                    mainAxisAlignment: MainAxisAlignment.end,
                    children: [
                      DesktopButton(
                        height: 28,
                        onPressed: _busy
                            ? null
                            : () => _runMutation(
                                () => widget.api.cancelAntigravityLogin(
                                  widget.endpoint,
                                  widget.providerId,
                                  loginId: pending['loginId']?.toString(),
                                ),
                              ),
                        child: const Text('取消授权'),
                      ),
                      const SizedBox(width: 6),
                      DesktopButton(
                        height: 28,
                        kind: DesktopButtonKind.primary,
                        onPressed: _busy
                            ? null
                            : () => _runMutation(
                                () => widget.api.submitAntigravityLoginCode(
                                  widget.endpoint,
                                  widget.providerId,
                                  pending['loginId']?.toString() ?? '',
                                  _codeController.text.trim(),
                                  accountLabel: _newLabelController.text.trim(),
                                ),
                              ),
                        child: const Text('提交授权码'),
                      ),
                    ],
                  ),
                ],
              ),
            ),
          ],
          const SizedBox(height: 12),
          if (accounts.isEmpty)
            Text(
              '尚未接入 Google 账号，点击上方按钮发起登录授权。',
              style: DesktopType.caption.copyWith(color: tokens.textMuted),
            )
          else
            for (final item in accounts) ...[
              _buildAccountCard(tokens, item),
              const SizedBox(height: 8),
            ],
        ],
      ),
    );
  }

  Widget _buildAccountCard(
    RcodexDesktopTokens tokens,
    Map<String, dynamic> item,
  ) {
    final id = item['id']?.toString() ?? '';
    final isActive = item['isActive'] == true;
    final editing = _editingAccountId == id;
    final quotas = ((item['quotas'] as List?) ?? const [])
        .whereType<Map>()
        .map((e) => e.cast<String, dynamic>())
        .toList(growable: false);

    return DesktopCard(
      padding: const EdgeInsets.all(12),
      borderColor: isActive ? tokens.semantic(DesktopTone.info).base : null,
      child: Column(
        crossAxisAlignment: CrossAxisAlignment.stretch,
        children: [
          Row(
            children: [
              Expanded(
                child: Column(
                  crossAxisAlignment: CrossAxisAlignment.start,
                  children: [
                    Text(
                      item['label']?.toString().isNotEmpty == true
                          ? item['label'].toString()
                          : (item['email']?.toString() ?? id),
                      style: DesktopType.ui.copyWith(
                        fontWeight: FontWeight.w600,
                      ),
                    ),
                    if (item['email'] != null)
                      Text(
                        '${item['email']}${item['plan'] != null ? ' · ${item['plan']}' : ''}',
                        style: DesktopType.caption.copyWith(
                          color: tokens.textMuted,
                        ),
                      ),
                  ],
                ),
              ),
              if (isActive)
                const DesktopBadge('当前生效', tone: DesktopTone.success),
            ],
          ),
          if (quotas.isNotEmpty) ...[
            const SizedBox(height: 8),
            Wrap(
              spacing: 8,
              runSpacing: 6,
              children: [
                for (final q in quotas.take(6)) _buildQuotaChip(tokens, q),
              ],
            ),
          ],
          const SizedBox(height: 8),
          if (editing)
            Row(
              children: [
                Expanded(
                  child: SizedBox(
                    height: 30,
                    child: TextField(
                      controller: _labelController,
                      maxLength: 64,
                      decoration: const InputDecoration(
                        hintText: '输入备注（最多 64 字）',
                        counterText: '',
                      ),
                    ),
                  ),
                ),
                const SizedBox(width: 6),
                DesktopButton(
                  height: 26,
                  kind: DesktopButtonKind.primary,
                  onPressed: _busy
                      ? null
                      : () => _runMutation(() async {
                          await widget.api.updateAntigravityAccountLabel(
                            widget.endpoint,
                            widget.providerId,
                            _labelController.text.trim(),
                            accountId: id,
                          );
                          if (mounted) {
                            setState(() => _editingAccountId = null);
                          }
                        }),
                  child: const Text('保存备注'),
                ),
                const SizedBox(width: 4),
                DesktopButton(
                  height: 26,
                  onPressed: () => setState(() => _editingAccountId = null),
                  child: const Text('取消'),
                ),
              ],
            )
          else
            Wrap(
              spacing: 6,
              runSpacing: 6,
              children: [
                DesktopButton(
                  height: 26,
                  onPressed: _busy
                      ? null
                      : () {
                          _labelController.text =
                              item['label']?.toString() ?? '';
                          setState(() => _editingAccountId = id);
                        },
                  child: const Text('编辑备注'),
                ),
                if (!isActive)
                  DesktopButton(
                    height: 26,
                    kind: DesktopButtonKind.secondary,
                    onPressed: _busy
                        ? null
                        : () => _runMutation(
                            () => widget.api.switchAntigravityAccount(
                              widget.endpoint,
                              widget.providerId,
                              id,
                            ),
                          ),
                    child: const Text('设为当前'),
                  ),
                DesktopButton(
                  height: 26,
                  onPressed: _busy
                      ? null
                      : () => _runMutation(
                          () => widget.api.refreshAntigravityQuotas(
                            widget.endpoint,
                            widget.providerId,
                            accountId: id,
                          ),
                        ),
                  child: const Text('刷新额度'),
                ),
                DesktopButton(
                  height: 26,
                  kind: DesktopButtonKind.danger,
                  onPressed: _busy
                      ? null
                      : () async {
                          final ok = await desktopConfirm(
                            context,
                            '删除账号槽位？',
                            '将移除该 Google 账号绑定并清理对应额度缓存。',
                            '删除',
                          );
                          if (!ok) return;
                          await _runMutation(
                            () => widget.api.removeAntigravityAccount(
                              widget.endpoint,
                              widget.providerId,
                              id,
                            ),
                          );
                        },
                  child: const Text('删除账号槽位'),
                ),
              ],
            ),
        ],
      ),
    );
  }

  Widget _buildQuotaChip(RcodexDesktopTokens tokens, Map<String, dynamic> q) {
    final pct = (q['remainingPercent'] as num?)?.toInt() ?? 0;
    final group = q['group']?.toString() ?? q['model']?.toString() ?? '额度';
    final window = q['window']?.toString() ?? '';
    return Container(
      padding: const EdgeInsets.symmetric(horizontal: 8, vertical: 4),
      decoration: BoxDecoration(
        color: tokens.muted.withValues(alpha: 0.6),
        borderRadius: BorderRadius.circular(DesktopRadius.sm),
      ),
      child: Text(
        '$group${window.isNotEmpty ? ' ($window)' : ''} · 剩余 $pct%',
        style: DesktopType.micro.copyWith(fontFeatures: DesktopType.figures),
      ),
    );
  }
}

/// 1:1 复刻 Console `DshUpstreamProvidersPanel`。
final class DshUpstreamProvidersPanel extends StatefulWidget {
  const DshUpstreamProvidersPanel({
    super.key,
    required this.extras,
    required this.endpoint,
    required this.provider,
    required this.allProviders,
    required this.draftBaseUrl,
    required this.onReloadProviders,
  });

  final ProviderGatewayExtras extras;
  final AuthConfig endpoint;
  final AgentProviderConfigModel? provider;
  final List<AgentProviderConfigModel> allProviders;
  final String draftBaseUrl;
  final VoidCallback onReloadProviders;

  @override
  State<DshUpstreamProvidersPanel> createState() =>
      _DshUpstreamProvidersPanelState();
}

class _DshUpstreamProvidersPanelState extends State<DshUpstreamProvidersPanel> {
  List<DshUpstreamProviderModel> _items = const [];
  bool _loading = false;
  bool _readOnly = false;
  String? _error;

  bool get _hasSavedUrl => (widget.provider?.baseUrl ?? '').trim().isNotEmpty;

  @override
  void initState() {
    super.initState();
    if (_hasSavedUrl) unawaited(_load());
  }

  Future<void> _load() async {
    final provider = widget.provider;
    if (provider == null || !_hasSavedUrl) return;
    setState(() {
      _loading = true;
      _error = null;
    });
    try {
      final res = await widget.extras.listDshUpstreamProviders(
        widget.endpoint,
        provider.id,
      );
      if (!mounted) return;
      setState(() {
        _items = res.items;
        _readOnly = res.readOnly;
        _loading = false;
      });
    } catch (error) {
      if (!mounted) return;
      setState(() {
        _error = '$error';
        _loading = false;
      });
    }
  }

  Future<void> _openEditor([DshUpstreamProviderModel? existing]) async {
    final provider = widget.provider;
    if (provider == null) return;
    final saved = await showDialog<bool>(
      context: context,
      barrierDismissible: false,
      builder: (ctx) => _DshUpstreamEditDialog(
        extras: widget.extras,
        endpoint: widget.endpoint,
        providerId: provider.id,
        existing: existing,
      ),
    );
    if (saved == true && mounted) {
      await _load();
      widget.onReloadProviders();
    }
  }

  Future<void> _openSyncDialog() async {
    final provider = widget.provider;
    if (provider == null) return;
    final candidates = widget.allProviders
        .where(
          (p) =>
              (p.type == AgentProviderType.openAiCompatible ||
                  p.type == AgentProviderType.codex ||
                  p.type == AgentProviderType.piAgent) &&
              (p.baseUrl ?? '').trim().isNotEmpty,
        )
        .toList(growable: false);
    if (candidates.isEmpty) {
      desktopToast(context, '暂无可用于同步的 OpenAI / Codex / PI Agent 模型源。');
      return;
    }
    var selectedId = candidates.first.id;
    final confirmed = await showDialog<bool>(
      context: context,
      builder: (ctx) => StatefulBuilder(
        builder: (ctx, setModalState) {
          final picked = candidates.firstWhere((c) => c.id == selectedId);
          return AlertDialog(
            title: const Text('从 rCodex 同步上游提供商'),
            content: SizedBox(
              width: 440,
              child: Column(
                mainAxisSize: MainAxisSize.min,
                crossAxisAlignment: CrossAxisAlignment.stretch,
                children: [
                  DropdownButtonFormField<String>(
                    initialValue: selectedId,
                    decoration: const InputDecoration(labelText: '选择来源'),
                    items: [
                      for (final c in candidates)
                        DropdownMenuItem(value: c.id, child: Text(c.displayName)),
                    ],
                    onChanged: (v) {
                      if (v != null) setModalState(() => selectedId = v);
                    },
                  ),
                  const SizedBox(height: 10),
                  Text(
                    '地址：${picked.baseUrl ?? ''}\n模型数：${picked.models.length} 个',
                    style: DesktopType.caption,
                  ),
                  if (_items.any((i) => i.name == picked.displayName))
                    const Padding(
                      padding: EdgeInsets.only(top: 8),
                      child: Text(
                        'DSH 中已存在同名提供商，确认后将覆盖原配置。',
                        style: DesktopType.caption,
                      ),
                    ),
                ],
              ),
            ),
            actions: [
              DesktopButton(
                onPressed: () => Navigator.pop(ctx, false),
                child: const Text('取消'),
              ),
              DesktopButton(
                kind: DesktopButtonKind.primary,
                onPressed: () => Navigator.pop(ctx, true),
                child: const Text('确认同步'),
              ),
            ],
          );
        },
      ),
    );
    if (confirmed != true || !mounted) return;
    try {
      await widget.extras.syncDshUpstreamProvider(
        widget.endpoint,
        provider.id,
        selectedId,
      );
      await _load();
      widget.onReloadProviders();
    } catch (error) {
      if (mounted) desktopToast(context, '$error');
    }
  }

  @override
  Widget build(BuildContext context) {
    final tokens = RcodexDesktopTokens.of(context);
    if (!_hasSavedUrl) {
      if (widget.draftBaseUrl.trim().isEmpty) return const SizedBox.shrink();
      return DesktopCard(
        padding: const EdgeInsets.all(12),
        child: Text(
          '保存连接配置后可管理上游提供商',
          style: DesktopType.caption.copyWith(color: tokens.textMuted),
        ),
      );
    }

    return DesktopFormSection(
      title: '上游提供商（${_items.length}）',
      child: Column(
        crossAxisAlignment: CrossAxisAlignment.stretch,
        children: [
          Wrap(
            spacing: 8,
            runSpacing: 6,
            children: [
              if (!_readOnly) ...[
                DesktopButton(
                  height: 28,
                  kind: DesktopButtonKind.secondary,
                  onPressed: _loading ? null : _openSyncDialog,
                  child: const Text('从 rCodex 同步'),
                ),
                DesktopButton(
                  height: 28,
                  kind: DesktopButtonKind.primary,
                  onPressed: _loading ? null : () => _openEditor(),
                  child: const Text('新增'),
                ),
              ],
              DesktopButton(
                height: 28,
                onPressed: _loading ? null : _load,
                child: Text(_loading ? '加载中…' : '刷新列表'),
              ),
            ],
          ),
          if (_error != null) ...[
            const SizedBox(height: 8),
            Text(
              _error!,
              style: DesktopType.caption.copyWith(
                color: tokens.semantic(DesktopTone.danger).foreground,
              ),
            ),
          ],
          const SizedBox(height: 10),
          if (_items.isEmpty && !_loading)
            Text(
              '尚未配置 DSH 上游提供商。',
              style: DesktopType.caption.copyWith(color: tokens.textMuted),
            )
          else
            for (final item in _items) ...[
              DesktopCard(
                padding: const EdgeInsets.all(10),
                child: Row(
                  children: [
                    Expanded(
                      child: Column(
                        crossAxisAlignment: CrossAxisAlignment.start,
                        children: [
                          Wrap(
                            spacing: 6,
                            children: [
                              Text(
                                item.name,
                                style: DesktopType.ui.copyWith(
                                  fontWeight: FontWeight.w600,
                                ),
                              ),
                              DesktopBadge(item.routeId),
                              DesktopBadge(item.protocol),
                            ],
                          ),
                          const SizedBox(height: 4),
                          Text(
                            '${item.baseUrl} · ${item.models.length} 模型',
                            style: DesktopType.code.copyWith(
                              fontSize: 11,
                              color: tokens.textMuted,
                            ),
                          ),
                        ],
                      ),
                    ),
                    if (!_readOnly) ...[
                      DesktopButton(
                        height: 26,
                        onPressed: () => _openEditor(item),
                        child: const Text('编辑'),
                      ),
                      const SizedBox(width: 4),
                      DesktopButton(
                        height: 26,
                        kind: DesktopButtonKind.danger,
                        onPressed: () async {
                          final ok = await desktopConfirm(
                            context,
                            '删除上游提供商「${item.name}」？',
                            '删除后 DSH 路由将不再转发到此上游。',
                            '确认删除',
                          );
                          if (!ok || widget.provider == null) return;
                          await widget.extras.deleteDshUpstreamProvider(
                            widget.endpoint,
                            widget.provider!.id,
                            item.routeId,
                          );
                          await _load();
                        },
                        child: const Text('删除'),
                      ),
                    ],
                  ],
                ),
              ),
              const SizedBox(height: 6),
            ],
        ],
      ),
    );
  }
}

final class _DshUpstreamEditDialog extends StatefulWidget {
  const _DshUpstreamEditDialog({
    required this.extras,
    required this.endpoint,
    required this.providerId,
    this.existing,
  });

  final ProviderGatewayExtras extras;
  final AuthConfig endpoint;
  final String providerId;
  final DshUpstreamProviderModel? existing;

  @override
  State<_DshUpstreamEditDialog> createState() => _DshUpstreamEditDialogState();
}

class _DshUpstreamEditDialogState extends State<_DshUpstreamEditDialog> {
  late final TextEditingController _name = TextEditingController(
    text: widget.existing?.name ?? '',
  );
  late final TextEditingController _routeId = TextEditingController(
    text: widget.existing?.routeId ?? '',
  );
  late String _protocol = widget.existing?.protocol ?? 'openai-completions';
  late final TextEditingController _baseUrl = TextEditingController(
    text: widget.existing?.baseUrl ?? '',
  );
  final _apiKey = TextEditingController();
  late final TextEditingController _models = TextEditingController(
    text: widget.existing?.models.join('\n') ?? '',
  );
  bool _showKey = false;
  bool _clearKey = false;
  bool _saving = false;
  String _error = '';

  @override
  void dispose() {
    _name.dispose();
    _routeId.dispose();
    _baseUrl.dispose();
    _apiKey.dispose();
    _models.dispose();
    super.dispose();
  }

  Future<void> _submit() async {
    final name = _name.text.trim();
    final routeId = _routeId.text.trim();
    final baseUrl = _baseUrl.text.trim();
    if (name.isEmpty) {
      setState(() => _error = '名称不能为空');
      return;
    }
    if (widget.existing == null &&
        !RegExp(r'^[a-z][a-z0-9]*(?:-[a-z0-9]+)*$').hasMatch(routeId)) {
      setState(() => _error = '路由 ID 须为小写字母开头的短横线标识（不超过 64 字符）');
      return;
    }
    if (!RegExp(r'^https?://\S+', caseSensitive: false).hasMatch(baseUrl) ||
        baseUrl.length > 2048) {
      setState(() => _error = '请输入有效的 http:// 或 https:// Base URL');
      return;
    }
    final models = _models.text
        .split('\n')
        .map((s) => s.trim())
        .where((s) => s.isNotEmpty)
        .take(256)
        .toList(growable: false);
    if (models.isEmpty) {
      setState(() => _error = '请至少填写 1 个模型 ID');
      return;
    }

    setState(() {
      _saving = true;
      _error = '';
    });
    final draft = DshUpstreamProviderDraft(
      routeId: routeId,
      name: name,
      protocol: _protocol,
      baseUrl: baseUrl,
      apiKey: _apiKey.text,
      clearApiKey: _clearKey,
      models: models,
    );
    try {
      if (widget.existing == null) {
        await widget.extras.createDshUpstreamProvider(
          widget.endpoint,
          widget.providerId,
          draft,
        );
      } else {
        await widget.extras.updateDshUpstreamProvider(
          widget.endpoint,
          widget.providerId,
          draft,
        );
      }
      if (mounted) Navigator.pop(context, true);
    } catch (error) {
      if (!mounted) return;
      setState(() {
        _saving = false;
        _error = '$error';
      });
    }
  }

  @override
  Widget build(BuildContext context) {
    final editing = widget.existing != null;
    return PopScope(
      canPop: !_saving,
      child: AlertDialog(
        title: Text(editing ? '编辑上游提供商' : '新增上游提供商'),
        content: SizedBox(
          width: 480,
          child: SingleChildScrollView(
            child: Column(
              mainAxisSize: MainAxisSize.min,
              crossAxisAlignment: CrossAxisAlignment.stretch,
              children: [
                TextField(
                  controller: _name,
                  decoration: const InputDecoration(labelText: '名称 *'),
                ),
                const SizedBox(height: 8),
                TextField(
                  controller: _routeId,
                  enabled: !editing,
                  maxLength: 64,
                  style: DesktopType.code,
                  decoration: const InputDecoration(
                    labelText: '路由 ID *',
                    counterText: '',
                  ),
                ),
                const SizedBox(height: 8),
                DropdownButtonFormField<String>(
                  initialValue: _protocol,
                  decoration: const InputDecoration(labelText: '接口协议'),
                  items: [
                    for (final (v, label) in piApiProtocolOptions.skip(1))
                      DropdownMenuItem(value: v, child: Text(label)),
                  ],
                  onChanged: (v) => setState(() => _protocol = v ?? _protocol),
                ),
                const SizedBox(height: 8),
                TextField(
                  controller: _baseUrl,
                  style: DesktopType.code,
                  decoration: const InputDecoration(labelText: 'Base URL *'),
                ),
                const SizedBox(height: 8),
                TextField(
                  controller: _apiKey,
                  obscureText: !_showKey,
                  decoration: InputDecoration(
                    labelText: editing ? 'API Key（留空保持不变）' : 'API Key',
                    suffixIcon: IconButton(
                      onPressed: () => setState(() => _showKey = !_showKey),
                      icon: DesktopIcon(
                        _showKey ? DesktopGlyph.eyeOff : DesktopGlyph.key,
                        size: 14,
                      ),
                    ),
                  ),
                ),
                if (editing && widget.existing!.hasApiKey)
                  CheckboxListTile(
                    dense: true,
                    contentPadding: EdgeInsets.zero,
                    value: _clearKey,
                    title: const Text('保存时清除已保存密钥', style: DesktopType.caption),
                    onChanged: (v) => setState(() => _clearKey = v == true),
                  ),
                const SizedBox(height: 8),
                TextField(
                  controller: _models,
                  maxLines: 4,
                  style: DesktopType.code.copyWith(fontSize: 12),
                  decoration: const InputDecoration(
                    labelText: '模型列表（每行一个，1~256 个）*',
                  ),
                ),
                if (_error.isNotEmpty)
                  Padding(
                    padding: const EdgeInsets.only(top: 8),
                    child: Text(_error, style: DesktopType.caption),
                  ),
              ],
            ),
          ),
        ),
        actions: [
          DesktopButton(
            onPressed: _saving ? null : () => Navigator.pop(context, false),
            child: const Text('取消'),
          ),
          DesktopButton(
            kind: DesktopButtonKind.primary,
            onPressed: _saving ? null : _submit,
            child: Text(editing ? '保存' : '添加'),
          ),
        ],
      ),
    );
  }
}
