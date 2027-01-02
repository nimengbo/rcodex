/// 1:1 复刻 Console `RemoteNodesPanel` + `RemoteNodeForm`（SSH 远程主机管理与诊断）。
library;

import 'dart:async';
import 'dart:math' as math;

import 'package:flutter/material.dart';
import 'package:flutter/services.dart';
import 'package:rcodex_protocol/models/remote_node.dart';
import 'package:rcodex_ui_kit/rcodex_ui_kit.dart';

import '../../gateway/desktop_data.dart';
import '../../gateway/desktop_gateway.dart';
import '../desktop_view_parts.dart';

const int _defaultRemotePort = 8787;

/// 系统管理 -> 远程主机（SSH 远端设备管理、环境探测、连接切换与诊断日志）。
final class SystemRemoteNodesSection extends StatefulWidget {
  const SystemRemoteNodesSection({
    super.key,
    required this.data,
    required this.gateway,
  });

  final DesktopData? data;
  final DesktopGateway? gateway;

  @override
  State<SystemRemoteNodesSection> createState() =>
      _SystemRemoteNodesSectionState();
}

final class _SystemRemoteNodesSectionState
    extends State<SystemRemoteNodesSection> {
  List<RemoteNodeSummaryModel> _nodes = const [];
  List<SshCandidateHostModel>? _candidates;
  ({String id, RemoteNodeProbeResultModel result})? _probe;
  ({String id, List<RemoteNodeLogEntryModel> entries})? _logs;

  bool _loading = false;
  bool _loadFailed = false;
  String _pendingKey = '';
  String _error = '';

  @override
  void initState() {
    super.initState();
    unawaited(_refresh());
  }

  @override
  void didUpdateWidget(covariant SystemRemoteNodesSection oldWidget) {
    super.didUpdateWidget(oldWidget);
    if (oldWidget.data?.endpoint.baseUrl != widget.data?.endpoint.baseUrl ||
        oldWidget.data?.endpoint.token != widget.data?.endpoint.token) {
      _candidates = null;
      _probe = null;
      _logs = null;
      _error = '';
      unawaited(_refresh());
    }
  }

  Future<void> _refresh() async {
    final data = widget.data;
    if (data == null) {
      if (mounted) {
        setState(() {
          _nodes = const [];
          _loadFailed = false;
          _loading = false;
        });
      }
      return;
    }
    setState(() {
      _loading = true;
      _loadFailed = false;
    });
    try {
      final list = await desktopSharedApi(data).fetchRemoteNodes(data.endpoint);
      if (!mounted || widget.data?.endpoint.baseUrl != data.endpoint.baseUrl) {
        return;
      }
      final remoteOnly = list
          .where((item) => item.id != 'local')
          .toList(growable: false);
      setState(() {
        _nodes = remoteOnly;
        _loading = false;
      });
      // 若当前激活的远程主机已掉线或被移除，同步状态
      final gw = widget.gateway;
      final activeId = gw?.activeRemoteNodeId;
      if (gw != null && activeId != null) {
        final matched = remoteOnly
            .where((item) => item.id == activeId)
            .firstOrNull;
        if (matched == null) {
          gw.setActiveRemoteNode(null);
        } else if (gw.activeRemoteNodeStatus != matched.status ||
            gw.activeRemoteNodeName != matched.name) {
          gw.setActiveRemoteNode(
            matched.id,
            name: matched.name,
            status: matched.status,
          );
        }
      }
    } catch (_) {
      if (!mounted || widget.data?.endpoint.baseUrl != data.endpoint.baseUrl) {
        return;
      }
      setState(() {
        _loading = false;
        _loadFailed = true;
      });
    }
  }

  Future<void> _runAction(
    String key,
    Future<void> Function(DesktopData data) action, {
    String? nodeId,
    bool refreshAfter = true,
  }) async {
    final data = widget.data;
    if (data == null || _pendingKey.isNotEmpty) return;
    setState(() {
      _pendingKey = key;
      _error = '';
    });
    try {
      await action(data);
    } on RemoteNodeApiException catch (err) {
      if (!mounted) return;
      if (nodeId != null && err.probe != null) {
        _probe = (id: nodeId, result: err.probe!);
      }
      setState(() => _error = err.message);
    } catch (_) {
      if (!mounted) return;
      setState(() => _error = '远程主机操作失败，请稍后重试');
    } finally {
      if (mounted) {
        setState(() => _pendingKey = '');
        if (refreshAfter) unawaited(_refresh());
      }
    }
  }

  Future<void> _loadCandidates() => _runAction(
    'candidates',
    (data) async {
      final res = await desktopSharedApi(
        data,
      ).fetchSshCandidateHosts(data.endpoint);
      if (!mounted) return;
      setState(() => _candidates = res);
    },
    refreshAfter: false,
  );

  Future<void> _importCandidate(SshCandidateHostModel candidate) => _runAction(
    'import:${candidate.alias}',
    (data) async {
      await desktopSharedApi(data).createRemoteNode(
        data.endpoint,
        RemoteNodeInput(
          name: candidate.alias,
          sshHost: candidate.alias,
          remotePort: _defaultRemotePort,
          autoStartRemoteGateway: true,
        ),
      );
      if (!mounted) return;
      setState(() {
        _candidates = _candidates
            ?.map(
              (item) => item.alias == candidate.alias
                  ? item.copyWith(alreadyImported: true)
                  : item,
            )
            .toList(growable: false);
      });
    },
  );

  Future<void> _openForm([RemoteNodeSummaryModel? node]) async {
    final data = widget.data;
    if (data == null || _pendingKey.isNotEmpty) return;
    final saved = await showDialog<bool>(
      context: context,
      barrierDismissible: false,
      builder: (ctx) => _RemoteNodeFormDialog(data: data, node: node),
    );
    if (saved == true && mounted) {
      unawaited(_refresh());
    }
  }

  Future<void> _confirmRemove(RemoteNodeSummaryModel node) async {
    final ok = await desktopConfirm(
      context,
      '移除远程主机？',
      '将断开连接并移除此主机的配置，不会删除远端的文件或会话。',
      '移除',
    );
    if (!ok || !mounted) return;
    await _runAction('remove:${node.id}', (data) async {
      await desktopSharedApi(data).deleteRemoteNode(data.endpoint, node.id);
      if (!mounted) return;
      if (widget.gateway?.activeRemoteNodeId == node.id) {
        widget.gateway?.setActiveRemoteNode(null);
      }
      setState(() {
        _candidates = null;
        if (_probe?.id == node.id) _probe = null;
        if (_logs?.id == node.id) _logs = null;
      });
    });
  }

  @override
  Widget build(BuildContext context) {
    final tokens = RcodexDesktopTokens.of(context);
    final danger = tokens.semantic(DesktopTone.danger);
    final gw = widget.gateway;
    final activeId = gw?.activeRemoteNodeId;

    if (widget.data == null) {
      return const DesktopEmpty(
        '尚未连接到工作区',
        detail: '工作区连接就绪后即可通过 SSH 探测并连接远程主机。',
      );
    }

    return Column(
      crossAxisAlignment: CrossAxisAlignment.stretch,
      children: [
        // 页头栏
        Wrap(
          spacing: 12,
          runSpacing: 10,
          alignment: WrapAlignment.spaceBetween,
          crossAxisAlignment: WrapCrossAlignment.center,
          children: [
            Column(
              crossAxisAlignment: CrossAxisAlignment.start,
              children: [
                Text(
                  '远程主机',
                  style: DesktopType.title.copyWith(
                    fontSize: 17,
                    fontWeight: FontWeight.w600,
                  ),
                ),
                const SizedBox(height: 2),
                Text(
                  '通过 SSH 连接远端设备，访问该主机的会话、终端指令与工作区。',
                  style: DesktopType.caption.copyWith(color: tokens.textMuted),
                ),
              ],
            ),
            Wrap(
              spacing: 8,
              runSpacing: 6,
              children: [
                DesktopButton(
                  kind: DesktopButtonKind.secondary,
                  height: 30,
                  onPressed: _pendingKey.isNotEmpty ? null : _loadCandidates,
                  child: const Text('从 SSH 配置导入'),
                ),
                DesktopButton(
                  kind: DesktopButtonKind.primary,
                  height: 30,
                  onPressed: _pendingKey.isNotEmpty ? null : () => _openForm(),
                  child: const Text('添加远程主机'),
                ),
              ],
            ),
          ],
        ),
        const SizedBox(height: 14),

        if (_pendingKey.isNotEmpty || _loading) ...[
          Padding(
            padding: const EdgeInsets.only(bottom: 10),
            child: Row(
              children: [
                const DesktopSpinner(size: 13),
                const SizedBox(width: 8),
                Text(
                  _pendingKey.isNotEmpty ? '正在处理…' : '正在加载远程主机…',
                  style: DesktopType.caption.copyWith(color: tokens.textMuted),
                ),
              ],
            ),
          ),
        ],
        if (_loadFailed) ...[
          Container(
            margin: const EdgeInsets.only(bottom: 12),
            padding: const EdgeInsets.symmetric(horizontal: 12, vertical: 10),
            decoration: BoxDecoration(
              color: danger.soft,
              borderRadius: BorderRadius.circular(DesktopRadius.md),
              border: Border.all(color: danger.border),
            ),
            child: Row(
              children: [
                Expanded(
                  child: Text(
                    '无法加载远程主机，请刷新重试。',
                    style: DesktopType.caption.copyWith(
                      color: danger.foreground,
                    ),
                  ),
                ),
                DesktopButton(
                  kind: DesktopButtonKind.secondary,
                  height: 26,
                  onPressed: _refresh,
                  child: const Text('重试'),
                ),
              ],
            ),
          ),
        ],
        if (_error.isNotEmpty) ...[
          Container(
            margin: const EdgeInsets.only(bottom: 12),
            padding: const EdgeInsets.symmetric(horizontal: 12, vertical: 10),
            decoration: BoxDecoration(
              color: danger.soft,
              borderRadius: BorderRadius.circular(DesktopRadius.md),
              border: Border.all(color: danger.border),
            ),
            child: Text(
              _error,
              style: DesktopType.caption.copyWith(color: danger.foreground),
            ),
          ),
        ],

        if (_candidates != null) ...[
          _buildCandidatesCard(tokens),
          const SizedBox(height: 12),
        ],

        if (_nodes.isEmpty && !_loadFailed && !_loading)
          Container(
            padding: const EdgeInsets.all(20),
            decoration: BoxDecoration(
              color: tokens.card,
              borderRadius: BorderRadius.circular(DesktopRadius.xl),
            ),
            child: Text(
              '尚未添加远程主机。',
              style: DesktopType.caption.copyWith(color: tokens.textMuted),
            ),
          )
        else
          for (final node in _nodes) ...[
            _buildNodeCard(
              tokens,
              node: node,
              isSelected: activeId == node.id,
              gateway: gw,
            ),
            const SizedBox(height: 12),
          ],
      ],
    );
  }

  Widget _buildCandidatesCard(RcodexDesktopTokens tokens) {
    final candidates = _candidates ?? const <SshCandidateHostModel>[];
    final importedHosts = _nodes
        .map((n) => (n.sshHost ?? '').toLowerCase())
        .where((s) => s.isNotEmpty)
        .toSet();

    return Container(
      padding: const EdgeInsets.all(14),
      decoration: BoxDecoration(
        color: tokens.card,
        borderRadius: BorderRadius.circular(DesktopRadius.xl),
      ),
      child: Column(
        crossAxisAlignment: CrossAxisAlignment.stretch,
        children: [
          Row(
            children: [
              Expanded(
                child: Text(
                  'SSH 配置中的主机',
                  style: DesktopType.caption.copyWith(
                    fontSize: 13,
                    fontWeight: FontWeight.w600,
                    color: tokens.textPrimary,
                  ),
                ),
              ),
              DesktopButton(
                kind: DesktopButtonKind.ghost,
                height: 26,
                onPressed: () => setState(() => _candidates = null),
                child: const Text('关闭'),
              ),
            ],
          ),
          const SizedBox(height: 8),
          if (candidates.isEmpty)
            Text(
              '未找到可导入的 SSH 主机。',
              style: DesktopType.caption.copyWith(color: tokens.textMuted),
            )
          else
            ConstrainedBox(
              constraints: const BoxConstraints(maxHeight: 256),
              child: SingleChildScrollView(
                child: Column(
                  children: [
                    for (var i = 0; i < candidates.length; i++) ...[
                      if (i > 0) Divider(height: 1, color: tokens.drawerHairline),
                      Padding(
                        padding: const EdgeInsets.symmetric(vertical: 8),
                        child: Row(
                          children: [
                            Expanded(
                              child: Column(
                                crossAxisAlignment: CrossAxisAlignment.start,
                                children: [
                                  Text(
                                    candidates[i].alias,
                                    maxLines: 1,
                                    overflow: TextOverflow.ellipsis,
                                    style: DesktopType.caption.copyWith(
                                      fontSize: 13,
                                      fontWeight: FontWeight.w500,
                                      color: tokens.textPrimary,
                                    ),
                                  ),
                                  if ((candidates[i].hostname ?? '')
                                      .isNotEmpty)
                                    Text(
                                      candidates[i].hostname!,
                                      maxLines: 1,
                                      overflow: TextOverflow.ellipsis,
                                      style: DesktopType.code.copyWith(
                                        fontSize: 11.5,
                                        color: tokens.textMuted,
                                      ),
                                    ),
                                ],
                              ),
                            ),
                            const SizedBox(width: 8),
                            Builder(
                              builder: (_) {
                                final imported =
                                    candidates[i].alreadyImported ||
                                    importedHosts.contains(
                                      candidates[i].alias.toLowerCase(),
                                    );
                                return DesktopButton(
                                  kind: DesktopButtonKind.secondary,
                                  height: 26,
                                  onPressed: (_pendingKey.isNotEmpty || imported)
                                      ? null
                                      : () => _importCandidate(candidates[i]),
                                  child: Text(imported ? '已导入' : '导入'),
                                );
                              },
                            ),
                          ],
                        ),
                      ),
                    ],
                  ],
                ),
              ),
            ),
        ],
      ),
    );
  }

  Widget _buildNodeCard(
    RcodexDesktopTokens tokens, {
    required RemoteNodeSummaryModel node,
    required bool isSelected,
    required DesktopGateway? gateway,
  }) {
    final statusTone = switch (node.status) {
      RemoteNodeStatus.connected => DesktopTone.success,
      RemoteNodeStatus.connecting ||
      RemoteNodeStatus.reconnecting => DesktopTone.warning,
      RemoteNodeStatus.error => DesktopTone.danger,
      RemoteNodeStatus.disconnected => DesktopTone.neutral,
    };

    return Container(
      padding: const EdgeInsets.all(16),
      decoration: BoxDecoration(
        color: tokens.card,
        borderRadius: BorderRadius.circular(DesktopRadius.xl),
        border: Border.all(
          color: isSelected ? tokens.primary : tokens.drawerHairline,
          width: isSelected ? 1.5 : 1,
        ),
      ),
      child: Column(
        crossAxisAlignment: CrossAxisAlignment.stretch,
        children: [
          Wrap(
            spacing: 8,
            runSpacing: 6,
            crossAxisAlignment: WrapCrossAlignment.center,
            children: [
              DesktopIcon(
                DesktopGlyph.server,
                size: 16,
                color: tokens.textMuted,
              ),
              ConstrainedBox(
                constraints: const BoxConstraints(maxWidth: 280),
                child: Text(
                  node.name.isNotEmpty ? node.name : (node.sshHost ?? node.id),
                  maxLines: 1,
                  overflow: TextOverflow.ellipsis,
                  style: DesktopType.body.copyWith(
                    fontSize: 14,
                    fontWeight: FontWeight.w600,
                  ),
                ),
              ),
              DesktopBadge(
                node.status.labelZh,
                tone: statusTone,
                outlined: node.status == RemoteNodeStatus.disconnected,
              ),
              if (isSelected)
                const DesktopBadge('当前主机', tone: DesktopTone.info),
              if ((node.remoteVersion ?? '').isNotEmpty)
                DesktopBadge('v${node.remoteVersion}', outlined: true),
              if (node.latencyMs != null)
                DesktopBadge('${node.latencyMs} ms', outlined: true),
            ],
          ),
          const SizedBox(height: 6),
          Text(
            '${node.sshHost ?? '--'}:${node.remotePort ?? _defaultRemotePort}',
            maxLines: 1,
            overflow: TextOverflow.ellipsis,
            style: DesktopType.code.copyWith(
              fontSize: 12,
              color: tokens.textMuted,
            ),
          ),
          if ((node.lastError ?? '').trim().isNotEmpty) ...[
            const SizedBox(height: 4),
            Text(
              translateRemoteNodeDiagnostic(
                node.lastError,
                fallback: '连接异常，请探测环境或查看诊断日志',
              ),
              style: DesktopType.caption.copyWith(
                color: tokens.semantic(DesktopTone.danger).foreground,
              ),
            ),
          ],
          const SizedBox(height: 12),
          Wrap(
            spacing: 8,
            runSpacing: 6,
            children: [
              DesktopButton(
                kind: DesktopButtonKind.secondary,
                height: 28,
                onPressed: _pendingKey.isNotEmpty
                    ? null
                    : () => _runAction('probe:${node.id}', (data) async {
                        final result = await desktopSharedApi(
                          data,
                        ).probeRemoteNode(data.endpoint, node.id);
                        if (!mounted) return;
                        setState(() => _probe = (id: node.id, result: result));
                      }, nodeId: node.id),
                child: const Text('探测环境'),
              ),
              DesktopButton(
                kind: DesktopButtonKind.secondary,
                height: 28,
                onPressed: _pendingKey.isNotEmpty
                    ? null
                    : () => _runAction('conn:${node.id}', (data) async {
                        final api = desktopSharedApi(data);
                        if (node.isDisconnectable) {
                          await api.disconnectRemoteNode(data.endpoint, node.id);
                          if (gateway?.activeRemoteNodeId == node.id) {
                            gateway?.setActiveRemoteNode(null);
                          }
                        } else {
                          await api.connectRemoteNode(data.endpoint, node.id);
                        }
                        if (mounted) setState(() => _probe = null);
                      }, nodeId: node.id),
                child: Text(node.isDisconnectable ? '断开' : '连接'),
              ),
              DesktopButton(
                kind: (node.isConnected && !isSelected)
                    ? DesktopButtonKind.primary
                    : DesktopButtonKind.secondary,
                height: 28,
                onPressed: (!node.isConnected ||
                        isSelected ||
                        _pendingKey.isNotEmpty ||
                        gateway == null)
                    ? null
                    : () => gateway.setActiveRemoteNode(
                        node.id,
                        name: node.name,
                        status: node.status,
                      ),
                child: const Text('切换到此主机'),
              ),
              DesktopButton(
                kind: DesktopButtonKind.ghost,
                height: 28,
                onPressed: _pendingKey.isNotEmpty
                    ? null
                    : () => _runAction(
                        'logs:${node.id}',
                        (data) async {
                          final entries = await desktopSharedApi(
                            data,
                          ).fetchRemoteNodeLogs(data.endpoint, node.id);
                          if (!mounted) return;
                          setState(
                            () => _logs = (id: node.id, entries: entries),
                          );
                        },
                        refreshAfter: false,
                      ),
                child: const Text('诊断日志'),
              ),
              DesktopButton(
                kind: DesktopButtonKind.ghost,
                height: 28,
                onPressed: _pendingKey.isNotEmpty ? null : () => _openForm(node),
                child: const Text('编辑'),
              ),
              DesktopButton(
                kind: DesktopButtonKind.ghost,
                height: 28,
                onPressed:
                    _pendingKey.isNotEmpty ? null : () => _confirmRemove(node),
                child: Text(
                  '移除',
                  style: TextStyle(
                    color: tokens.semantic(DesktopTone.danger).foreground,
                  ),
                ),
              ),
            ],
          ),

          if (_probe != null && _probe!.id == node.id) ...[
            const SizedBox(height: 12),
            _ProbeResultBox(result: _probe!.result),
          ],
          if (_logs != null && _logs!.id == node.id) ...[
            const SizedBox(height: 12),
            _LogsBox(
              entries: _logs!.entries,
              onClose: () => setState(() => _logs = null),
            ),
          ],
        ],
      ),
    );
  }
}

final class _ProbeResultBox extends StatelessWidget {
  const _ProbeResultBox({required this.result});

  final RemoteNodeProbeResultModel result;

  @override
  Widget build(BuildContext context) {
    final tokens = RcodexDesktopTokens.of(context);
    return Container(
      padding: const EdgeInsets.all(12),
      decoration: BoxDecoration(
        color: tokens.muted.withValues(alpha: 0.45),
        borderRadius: BorderRadius.circular(DesktopRadius.md),
      ),
      child: Column(
        crossAxisAlignment: CrossAxisAlignment.start,
        children: [
          for (final code in result.diagnostics)
            Padding(
              padding: const EdgeInsets.only(bottom: 3),
              child: Text(
                translateRemoteNodeDiagnostic(code, fallback: code),
                style: DesktopType.caption,
              ),
            ),
          if ((result.nodeVersion ?? '').isNotEmpty)
            Text(
              'Node.js ${result.nodeVersion}',
              style: DesktopType.caption,
            ),
          if ((result.gatewayBinPath ?? '').isNotEmpty)
            SelectableText(
              result.gatewayBinPath!,
              style: DesktopType.code.copyWith(
                fontSize: 11.5,
                color: tokens.textMuted,
              ),
            ),
          if (result.missingDependencies.contains('node'))
            Text(
              '请先在远端安装 Node.js 22.13 或更高版本。',
              style: DesktopType.caption.copyWith(
                color: tokens.semantic(DesktopTone.warning).foreground,
              ),
            ),
          if ((result.installHint ?? '').isNotEmpty) ...[
            const SizedBox(height: 6),
            Row(
              children: [
                Expanded(
                  child: Column(
                    crossAxisAlignment: CrossAxisAlignment.start,
                    children: [
                      Text('在远端执行安装命令', style: DesktopType.micro),
                      SelectableText(
                        result.installHint!,
                        style: DesktopType.code.copyWith(fontSize: 11.5),
                      ),
                    ],
                  ),
                ),
                DesktopIconAction(
                  DesktopGlyph.copy,
                  '复制命令',
                  () async {
                    await Clipboard.setData(
                      ClipboardData(text: result.installHint!),
                    );
                    if (context.mounted) {
                      desktopToast(context, '已复制远端安装命令');
                    }
                  },
                ),
              ],
            ),
          ],
        ],
      ),
    );
  }
}

final class _LogsBox extends StatelessWidget {
  const _LogsBox({required this.entries, required this.onClose});

  final List<RemoteNodeLogEntryModel> entries;
  final VoidCallback onClose;

  @override
  Widget build(BuildContext context) {
    final tokens = RcodexDesktopTokens.of(context);
    return Container(
      padding: const EdgeInsets.all(12),
      decoration: BoxDecoration(
        color: tokens.muted.withValues(alpha: 0.45),
        borderRadius: BorderRadius.circular(DesktopRadius.md),
      ),
      child: Column(
        crossAxisAlignment: CrossAxisAlignment.stretch,
        children: [
          Row(
            children: [
              Expanded(
                child: Text(
                  '诊断日志',
                  style: DesktopType.caption.copyWith(
                    fontWeight: FontWeight.w600,
                    color: tokens.textPrimary,
                  ),
                ),
              ),
              DesktopButton(
                kind: DesktopButtonKind.ghost,
                height: 24,
                onPressed: onClose,
                child: const Text('关闭'),
              ),
            ],
          ),
          const SizedBox(height: 6),
          if (entries.isEmpty)
            Text(
              '暂无诊断日志。',
              style: DesktopType.caption.copyWith(color: tokens.textMuted),
            )
          else
            ConstrainedBox(
              constraints: const BoxConstraints(maxHeight: 224),
              child: SingleChildScrollView(
                child: Column(
                  crossAxisAlignment: CrossAxisAlignment.start,
                  children: [
                    for (final entry in entries)
                      Padding(
                        padding: const EdgeInsets.only(bottom: 4),
                        child: Text(
                          '${_formatTs(entry.timestamp)} · ${translateRemoteNodeDiagnostic(entry.code, fallback: entry.code)}',
                          style: DesktopType.caption.copyWith(
                            fontSize: 11.5,
                            color: tokens.textSecondary,
                          ),
                        ),
                      ),
                  ],
                ),
              ),
            ),
        ],
      ),
    );
  }

  String _formatTs(String iso) {
    final dt = DateTime.tryParse(iso)?.toLocal();
    if (dt == null) return iso;
    String two(int v) => v.toString().padLeft(2, '0');
    return '${dt.year}-${two(dt.month)}-${two(dt.day)} ${two(dt.hour)}:${two(dt.minute)}:${two(dt.second)}';
  }
}

final class _RemoteNodeFormDialog extends StatefulWidget {
  const _RemoteNodeFormDialog({required this.data, this.node});

  final DesktopData data;
  final RemoteNodeSummaryModel? node;

  @override
  State<_RemoteNodeFormDialog> createState() => _RemoteNodeFormDialogState();
}

final class _RemoteNodeFormDialogState extends State<_RemoteNodeFormDialog> {
  late final _nameCtrl = TextEditingController(text: widget.node?.name ?? '');
  late final _sshHostCtrl = TextEditingController(
    text: widget.node?.sshHost ?? '',
  );
  late final _remotePortCtrl = TextEditingController(
    text: '${widget.node?.remotePort ?? _defaultRemotePort}',
  );
  final _tokenCtrl = TextEditingController();
  late final _hostnameCtrl = TextEditingController(
    text: widget.node?.hostname ?? '',
  );
  late final _userCtrl = TextEditingController(text: widget.node?.user ?? '');
  late final _sshPortCtrl = TextEditingController(
    text: widget.node?.port != null ? '${widget.node!.port}' : '',
  );
  final _identityFileCtrl = TextEditingController();
  late final _gatewayBinCtrl = TextEditingController(
    text: widget.node?.remoteGatewayBin ?? '',
  );

  late bool _autoStart = widget.node?.autoStartRemoteGateway ?? true;
  bool _advancedOpen = false;
  bool _showToken = false;
  bool _saving = false;
  String _error = '';

  @override
  void dispose() {
    _nameCtrl.dispose();
    _sshHostCtrl.dispose();
    _remotePortCtrl.dispose();
    _tokenCtrl.dispose();
    _hostnameCtrl.dispose();
    _userCtrl.dispose();
    _sshPortCtrl.dispose();
    _identityFileCtrl.dispose();
    _gatewayBinCtrl.dispose();
    super.dispose();
  }

  Future<void> _save() async {
    final sshHost = _sshHostCtrl.text.trim();
    if (sshHost.isEmpty) {
      setState(() => _error = '请填写 SSH 主机或别名');
      return;
    }
    final remotePort = int.tryParse(_remotePortCtrl.text.trim());
    if (remotePort == null || remotePort < 1024 || remotePort > 65535) {
      setState(() => _error = '远端 Gateway 端口需在 1024~65535 之间');
      return;
    }
    final sshPortRaw = _sshPortCtrl.text.trim();
    final sshPort = sshPortRaw.isEmpty ? null : int.tryParse(sshPortRaw);
    if (sshPortRaw.isNotEmpty &&
        (sshPort == null || sshPort < 1 || sshPort > 65535)) {
      setState(() => _error = 'SSH 端口需在 1~65535 之间');
      return;
    }

    setState(() {
      _saving = true;
      _error = '';
    });
    final input = RemoteNodeInput(
      name: _nameCtrl.text.trim(),
      sshHost: sshHost,
      remotePort: remotePort,
      remoteToken: _tokenCtrl.text.trim().isEmpty
          ? null
          : _tokenCtrl.text.trim(),
      autoStartRemoteGateway: _autoStart,
      hostname: _hostnameCtrl.text.trim(),
      user: _userCtrl.text.trim(),
      port: sshPort,
      identityFile: _identityFileCtrl.text.trim(),
      remoteGatewayBin: _gatewayBinCtrl.text.trim(),
    );
    try {
      final api = desktopSharedApi(widget.data);
      if (widget.node != null) {
        await api.updateRemoteNode(
          widget.data.endpoint,
          widget.node!.id,
          input,
        );
      } else {
        await api.createRemoteNode(widget.data.endpoint, input);
      }
      if (!mounted) return;
      Navigator.of(context).pop(true);
    } on RemoteNodeApiException catch (err) {
      if (!mounted) return;
      setState(() {
        _saving = false;
        _error = err.message;
      });
    } catch (_) {
      if (!mounted) return;
      setState(() {
        _saving = false;
        _error = '保存远程主机失败，请检查字段后重试';
      });
    }
  }

  @override
  Widget build(BuildContext context) {
    final tokens = RcodexDesktopTokens.of(context);
    final danger = tokens.semantic(DesktopTone.danger);
    final isEdit = widget.node != null;
    final dialogWidth = math.min(512.0, MediaQuery.sizeOf(context).width - 48);

    return Dialog(
      backgroundColor: tokens.popover,
      shape: RoundedRectangleBorder(
        borderRadius: BorderRadius.circular(DesktopRadius.xl),
      ),
      child: SizedBox(
        width: dialogWidth,
        child: ConstrainedBox(
          constraints: const BoxConstraints(maxHeight: 680),
          child: ClipRRect(
            borderRadius: BorderRadius.circular(DesktopRadius.xl),
            child: Column(
              mainAxisSize: MainAxisSize.min,
              crossAxisAlignment: CrossAxisAlignment.stretch,
              children: [
                Container(
                  padding: const EdgeInsets.symmetric(
                    horizontal: 20,
                    vertical: 14,
                  ),
                  decoration: BoxDecoration(
                    border: Border(
                      bottom: BorderSide(color: tokens.drawerHairline),
                    ),
                  ),
                  child: Row(
                    children: [
                      Expanded(
                        child: Text(
                          isEdit ? '编辑远程主机' : '添加远程主机',
                          style: DesktopType.title.copyWith(fontSize: 15),
                        ),
                      ),
                      DesktopIconAction(
                        DesktopGlyph.close,
                        '关闭',
                        _saving
                            ? null
                            : () => Navigator.of(context).pop(false),
                      ),
                    ],
                  ),
                ),
                Flexible(
                  child: SingleChildScrollView(
                    padding: const EdgeInsets.all(20),
                    child: Column(
                      crossAxisAlignment: CrossAxisAlignment.stretch,
                      children: [
                        DesktopFormField(
                          label: '显示名称',
                          child: DesktopTextInput(
                            controller: _nameCtrl,
                            enabled: !_saving,
                            hintText: '可选，默认使用 SSH 主机别名',
                          ),
                        ),
                        const SizedBox(height: 12),
                        DesktopFormField(
                          label: 'SSH 主机或别名',
                          required: true,
                          child: DesktopTextInput(
                            controller: _sshHostCtrl,
                            enabled: !_saving,
                            hintText: '例如：gpu-box 或 dev@10.0.0.12',
                          ),
                        ),
                        const SizedBox(height: 12),
                        DesktopFormField(
                          label: '远端 Gateway 端口',
                          required: true,
                          child: DesktopTextInput(
                            controller: _remotePortCtrl,
                            enabled: !_saving,
                            hintText: '8787',
                          ),
                        ),
                        const SizedBox(height: 12),
                        DesktopFormField(
                          label: '远端 Gateway 令牌',
                          child: Row(
                            children: [
                              Expanded(
                                child: DesktopTextInput(
                                  controller: _tokenCtrl,
                                  enabled: !_saving,
                                  obscureText: !_showToken,
                                  hintText: 'Bearer Token',
                                ),
                              ),
                              const SizedBox(width: 6),
                              DesktopButton(
                                height: 32,
                                kind: DesktopButtonKind.secondary,
                                onPressed: () =>
                                    setState(() => _showToken = !_showToken),
                                child: DesktopIcon(
                                  _showToken
                                      ? DesktopGlyph.eyeOff
                                      : DesktopGlyph.key,
                                  size: 13,
                                  color: tokens.textMuted,
                                ),
                              ),
                            ],
                          ),
                        ),
                        const SizedBox(height: 5),
                        Text(
                          isEdit ? '留空则保留现有令牌。' : '复用已有 Gateway 时填写其令牌；否则自动生成。',
                          style: DesktopType.caption.copyWith(
                            fontSize: 11.5,
                            color: tokens.textMuted,
                          ),
                        ),
                        if (!isEdit) ...[
                          const SizedBox(height: 3),
                          Text(
                            '请先确认本机已验证该 SSH 主机密钥，并可免密登录。',
                            style: DesktopType.caption.copyWith(
                              fontSize: 11.5,
                              color: tokens.textMuted,
                            ),
                          ),
                        ],
                        const SizedBox(height: 10),
                        Row(
                          children: [
                            Checkbox(
                              value: _autoStart,
                              onChanged: _saving
                                  ? null
                                  : (v) =>
                                        setState(() => _autoStart = v != false),
                            ),
                            Expanded(
                              child: GestureDetector(
                                onTap: _saving
                                    ? null
                                    : () => setState(
                                        () => _autoStart = !_autoStart,
                                      ),
                                child: const Text(
                                  '需要时启动远端 Gateway',
                                  style: DesktopType.caption,
                                ),
                              ),
                            ),
                          ],
                        ),
                        const SizedBox(height: 8),
                        // 默认折叠「高级 SSH 设置」手风琴
                        InkWell(
                          onTap: () =>
                              setState(() => _advancedOpen = !_advancedOpen),
                          borderRadius: BorderRadius.circular(DesktopRadius.md),
                          child: Container(
                            padding: const EdgeInsets.symmetric(
                              horizontal: 12,
                              vertical: 8,
                            ),
                            decoration: BoxDecoration(
                              borderRadius: BorderRadius.circular(
                                DesktopRadius.md,
                              ),
                            ),
                            child: Row(
                              children: [
                                Expanded(
                                  child: Text(
                                    '高级 SSH 设置',
                                    style: DesktopType.caption.copyWith(
                                      fontWeight: FontWeight.w500,
                                      color: tokens.textPrimary,
                                    ),
                                  ),
                                ),
                                DesktopIcon(
                                  _advancedOpen
                                      ? DesktopGlyph.chevronUp
                                      : DesktopGlyph.chevronDown,
                                  size: 13,
                                  color: tokens.textMuted,
                                ),
                              ],
                            ),
                          ),
                        ),
                        if (_advancedOpen) ...[
                          const SizedBox(height: 10),
                          Row(
                            children: [
                              Expanded(
                                child: DesktopFormField(
                                  label: '主机地址',
                                  child: DesktopTextInput(
                                    controller: _hostnameCtrl,
                                    enabled: !_saving,
                                  ),
                                ),
                              ),
                              const SizedBox(width: 10),
                              Expanded(
                                child: DesktopFormField(
                                  label: 'SSH 用户',
                                  child: DesktopTextInput(
                                    controller: _userCtrl,
                                    enabled: !_saving,
                                  ),
                                ),
                              ),
                            ],
                          ),
                          const SizedBox(height: 10),
                          Row(
                            children: [
                              Expanded(
                                child: DesktopFormField(
                                  label: 'SSH 端口',
                                  child: DesktopTextInput(
                                    controller: _sshPortCtrl,
                                    enabled: !_saving,
                                    hintText: '22',
                                  ),
                                ),
                              ),
                              const SizedBox(width: 10),
                              Expanded(
                                child: DesktopFormField(
                                  label: 'SSH 密钥文件路径',
                                  child: DesktopTextInput(
                                    controller: _identityFileCtrl,
                                    enabled: !_saving,
                                    hintText: '~/.ssh/id_ed25519',
                                  ),
                                ),
                              ),
                            ],
                          ),
                          const SizedBox(height: 10),
                          DesktopFormField(
                            label: '远端 Gateway 可执行文件',
                            child: DesktopTextInput(
                              controller: _gatewayBinCtrl,
                              enabled: !_saving,
                            ),
                          ),
                        ],
                        if (_error.isNotEmpty) ...[
                          const SizedBox(height: 12),
                          Text(
                            _error,
                            style: DesktopType.caption.copyWith(
                              color: danger.foreground,
                            ),
                          ),
                        ],
                      ],
                    ),
                  ),
                ),
                Container(
                  padding: const EdgeInsets.symmetric(
                    horizontal: 20,
                    vertical: 12,
                  ),
                  decoration: BoxDecoration(
                    color: tokens.card,
                    border: Border(top: BorderSide(color: tokens.drawerHairline)),
                  ),
                  child: Row(
                    mainAxisAlignment: MainAxisAlignment.end,
                    children: [
                      DesktopButton(
                        kind: DesktopButtonKind.secondary,
                        height: 30,
                        onPressed: _saving
                            ? null
                            : () => Navigator.of(context).pop(false),
                        child: const Text('取消'),
                      ),
                      const SizedBox(width: 8),
                      DesktopButton(
                        kind: DesktopButtonKind.primary,
                        height: 30,
                        onPressed: _saving ? null : _save,
                        child: Text(_saving ? '保存中…' : '保存'),
                      ),
                    ],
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
