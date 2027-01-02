import 'dart:async';

import 'package:flutter/material.dart';
import 'package:rcodex_protocol/models/diagnostics_info.dart';
import 'package:rcodex_protocol/models/provider_quota_summary.dart';
import 'package:rcodex_ui_kit/rcodex_ui_kit.dart';

import '../gateway/desktop_data.dart';
import '../platform/desktop_window.dart';
import '../views/desktop_view_parts.dart';
import 'desktop_quota_helpers.dart';

/// 侧边栏底栏「状态与额度」336px 悬浮 Popover：系统状态 + 模型额度双 Tab。
final class HealthQuotaPopover extends StatefulWidget {
  const HealthQuotaPopover({
    super.key,
    required this.data,
    required this.connected,
    required this.onClose,
    required this.onOpenUsage,
  });

  final DesktopData? data;
  final bool connected;
  final VoidCallback onClose;
  final VoidCallback onOpenUsage;

  @override
  State<HealthQuotaPopover> createState() => _HealthQuotaPopoverState();
}

final class _HealthQuotaPopoverState extends State<HealthQuotaPopover> {
  var _tab = 0;
  var _loading = false;
  DiagnosticsInfoModel? _diagnostics;
  String? _error;

  var _quotaLoading = false;
  String? _quotaError;
  List<ProviderQuotaSummaryItem>? _quotaItems;
  var _quotaRequestSeq = 0;
  Timer? _quotaFollowupTimer;
  static const _followupDelays = [
    Duration(milliseconds: 1800),
    Duration(milliseconds: 3600),
    Duration(milliseconds: 7200),
  ];
  bool _quotaFollowupsExhausted = false;

  @override
  void initState() {
    super.initState();
    _loading = widget.data != null && widget.connected;
    unawaited(_loadHealth(fromInit: true));
  }

  @override
  void didUpdateWidget(covariant HealthQuotaPopover oldWidget) {
    super.didUpdateWidget(oldWidget);
    if (!widget.connected || widget.data == null) {
      _clearQuotaFollowup();
      _quotaRequestSeq++;
      return;
    }
    if (!identical(oldWidget.data, widget.data) ||
        (!oldWidget.connected && widget.connected)) {
      unawaited(_loadHealth());
      if (_tab == 1) {
        unawaited(_loadQuota());
      }
    }
  }

  @override
  void dispose() {
    _clearQuotaFollowup();
    _quotaRequestSeq++;
    super.dispose();
  }

  void _clearQuotaFollowup() {
    _quotaFollowupTimer?.cancel();
    _quotaFollowupTimer = null;
  }

  void _switchTab(int value) {
    if (_tab == value) return;
    setState(() => _tab = value);
    if (value == 0) {
      _clearQuotaFollowup();
      unawaited(_loadHealth());
    } else {
      unawaited(_loadQuota());
    }
  }

  Future<void> _loadHealth({bool fromInit = false}) async {
    final data = widget.data;
    if (data == null || !widget.connected) return;
    if (!fromInit) {
      setState(() {
        _loading = true;
        _error = null;
      });
    } else {
      _loading = true;
      _error = null;
    }
    try {
      final info = await data.diagnostics();
      if (!mounted) return;
      setState(() {
        _diagnostics = info;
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

  Future<void> _loadQuota({bool refresh = false, int attempt = 0}) async {
    _clearQuotaFollowup();
    final data = widget.data;
    if (data == null || !widget.connected) return;
    final seq = ++_quotaRequestSeq;
    setState(() {
      if (attempt == 0) _quotaLoading = true;
      _quotaError = null;
    });
    try {
      final summary = await desktopSharedApi(
        data,
      ).fetchProviderQuotaSummary(data.endpoint, refresh: refresh);
      if (!mounted || seq != _quotaRequestSeq) return;
      final nextItems = summary.items;
      setState(() {
        _quotaItems = nextItems;
        _quotaFollowupsExhausted = attempt >= _followupDelays.length;
        _quotaLoading = false;
      });

      final hasRefreshing = nextItems.any(
        (item) => getQuotaCacheState(item).refreshing,
      );
      if (hasRefreshing && !_quotaFollowupsExhausted && _tab == 1) {
        _quotaFollowupTimer = Timer(_followupDelays[attempt], () {
          _quotaFollowupTimer = null;
          if (mounted && _tab == 1 && widget.connected) {
            unawaited(_loadQuota(attempt: attempt + 1));
          }
        });
      }
    } catch (error) {
      if (!mounted || seq != _quotaRequestSeq) return;
      setState(() {
        _quotaError = '$error'.replaceFirst('Exception: ', '');
        _quotaLoading = false;
      });
    }
  }

  @override
  Widget build(BuildContext context) {
    final tokens = RcodexDesktopTokens.of(context);
    final info = _diagnostics;
    final busy = _tab == 0 ? _loading : _quotaLoading;
    return Padding(
      padding: const EdgeInsets.all(12),
      child: Column(
        mainAxisSize: MainAxisSize.min,
        crossAxisAlignment: CrossAxisAlignment.stretch,
        children: [
          Row(
            children: [
              Expanded(
                child: DesktopSegmentedControl<int>(
                  value: _tab,
                  height: 28,
                  expand: true,
                  onChanged: _switchTab,
                  options: const [
                    (value: 0, label: '系统状态', icon: null),
                    (value: 1, label: '模型额度', icon: null),
                  ],
                ),
              ),
              const SizedBox(width: 8),
              if (info != null && info.gatewayVersion.isNotEmpty)
                Padding(
                  padding: const EdgeInsets.only(right: 6),
                  child: DesktopBadge(
                    'v${info.gatewayVersion}',
                    tone: DesktopTone.neutral,
                  ),
                ),
              DesktopButton(
                tooltip: _tab == 0 ? '刷新状态' : '刷新额度',
                height: 28,
                padding: const EdgeInsets.symmetric(horizontal: 6),
                onPressed: (!widget.connected || busy)
                    ? null
                    : () => _tab == 0
                          ? unawaited(_loadHealth())
                          : unawaited(_loadQuota(refresh: true)),
                child: busy
                    ? const DesktopSpinner(size: 13)
                    : const DesktopIcon(DesktopGlyph.refresh, size: 13),
              ),
            ],
          ),
          const SizedBox(height: 12),
          if (!widget.connected)
            Padding(
              padding: const EdgeInsets.symmetric(vertical: 16),
              child: Text(
                '工作区服务尚未就绪，连接后可查看运行负载与模型额度。',
                style: DesktopType.caption.copyWith(color: tokens.textMuted),
                textAlign: TextAlign.center,
              ),
            )
          else if (_tab == 0) ...[
            if (_loading && info == null)
              const Column(
                children: [
                  DesktopSkeleton(height: 14),
                  SizedBox(height: 8),
                  DesktopSkeleton(height: 14),
                  SizedBox(height: 8),
                  DesktopSkeleton(height: 14),
                ],
              )
            else if (_error != null && info == null)
              Text(
                '加载状态失败：$_error',
                style: DesktopType.caption.copyWith(
                  color: tokens.semantic(DesktopTone.danger).foreground,
                ),
              )
            else
              _buildHealthTab(tokens, info),
          ] else
            _buildQuotaTab(tokens),
        ],
      ),
    );
  }

  Widget _buildHealthTab(
    RcodexDesktopTokens tokens,
    DiagnosticsInfoModel? info,
  ) {
    final health = info?.serverHealth;
    final cpuRatio = ((health?.cpuUsagePercent ?? 0) / 100).clamp(0.0, 1.0);
    final memRatio = ((health?.memoryUsedPercent ?? 0) / 100).clamp(0.0, 1.0);
    final firstDisk = health?.disks.isNotEmpty == true
        ? health!.disks.first
        : null;
    final diskTotal = firstDisk?.totalBytes ?? 0;
    final diskFree = firstDisk?.freeBytes ?? 0;
    final diskUsed = (diskTotal - diskFree).clamp(0, diskTotal);
    final diskRatio = diskTotal > 0
        ? (diskUsed / diskTotal).clamp(0.0, 1.0)
        : 0.0;
    final unavailable =
        info?.agentProviders.items
            .where((item) => item.enabled && item.status != 'ready')
            .toList(growable: false) ??
        const [];

    return Column(
      crossAxisAlignment: CrossAxisAlignment.stretch,
      children: [
        _MetricBar(
          label: 'CPU 负载',
          detail: health?.cpuUsagePercent != null
              ? '${health!.cpuUsagePercent!.toStringAsFixed(0)}%'
              : '--',
          ratio: cpuRatio,
          tone: cpuRatio > 0.85
              ? DesktopTone.danger
              : cpuRatio > 0.65
              ? DesktopTone.warning
              : DesktopTone.info,
        ),
        const SizedBox(height: 8),
        _MetricBar(
          label: '内存占用',
          detail: health?.memoryUsedPercent != null
              ? '${health!.memoryUsedPercent!.toStringAsFixed(0)}%'
              : '--',
          ratio: memRatio,
          tone: memRatio > 0.88
              ? DesktopTone.danger
              : memRatio > 0.72
              ? DesktopTone.warning
              : DesktopTone.success,
        ),
        const SizedBox(height: 8),
        _MetricBar(
          label: firstDisk?.label.isNotEmpty == true
              ? '磁盘 (${firstDisk!.label})'
              : '磁盘空间',
          detail: diskTotal > 0
              ? '${_formatBytes(diskUsed)} / ${_formatBytes(diskTotal)}'
              : '--',
          ratio: diskRatio,
          tone: diskRatio > 0.90 ? DesktopTone.danger : DesktopTone.neutral,
        ),
        if (info != null) ...[
          const SizedBox(height: 10),
          const Divider(),
          const SizedBox(height: 8),
          Row(
            children: [
              Text(
                '活跃会话 ${info.runningCount}/${info.sessionCount}',
                style: DesktopType.caption.copyWith(
                  fontSize: 11.5,
                  color: tokens.textSecondary,
                ),
              ),
              const Spacer(),
              if (info.pendingApprovalCount > 0)
                DesktopBadge(
                  '${info.pendingApprovalCount} 待审批',
                  tone: DesktopTone.warning,
                ),
            ],
          ),
        ],
        if (unavailable.isNotEmpty) ...[
          const SizedBox(height: 8),
          for (final item in unavailable.take(2))
            Padding(
              padding: const EdgeInsets.only(bottom: 4),
              child: Row(
                crossAxisAlignment: CrossAxisAlignment.start,
                children: [
                  Padding(
                    padding: const EdgeInsets.only(top: 2),
                    child: DesktopIcon(
                      DesktopGlyph.alertTriangle,
                      size: 12,
                      color: tokens.semantic(DesktopTone.warning).foreground,
                    ),
                  ),
                  const SizedBox(width: 6),
                  Expanded(
                    child: Text(
                      '${item.displayName}: ${item.message ?? item.status}',
                      maxLines: 2,
                      overflow: TextOverflow.ellipsis,
                      style: DesktopType.caption.copyWith(
                        fontSize: 11.5,
                        color: tokens.textSecondary,
                      ),
                    ),
                  ),
                ],
              ),
            ),
        ],
      ],
    );
  }

  Widget _buildQuotaTab(RcodexDesktopTokens tokens) {
    final danger = tokens.semantic(DesktopTone.danger);
    final rawItems = _quotaItems;
    final visibleItems = buildVisibleQuotaItems(rawItems);
    final antigravityCount = visibleItems
        .where((item) => item.kind == 'antigravity')
        .length;
    final codexCount = visibleItems
        .where((item) => item.kind == 'rate-limits')
        .length;

    return Column(
      mainAxisSize: MainAxisSize.min,
      crossAxisAlignment: CrossAxisAlignment.stretch,
      children: [
        if (_quotaLoading && rawItems == null)
          const Column(
            children: [
              DesktopSkeleton(height: 54),
              SizedBox(height: 8),
              DesktopSkeleton(height: 54),
            ],
          )
        else if (_quotaError != null && _quotaError!.isNotEmpty)
          Padding(
            padding: const EdgeInsets.symmetric(vertical: 14),
            child: Text(
              _quotaError!,
              style: DesktopType.caption.copyWith(color: danger.foreground),
              textAlign: TextAlign.center,
            ),
          )
        else if (visibleItems.isEmpty)
          Padding(
            padding: const EdgeInsets.symmetric(vertical: 16, horizontal: 6),
            child: Text(
              rawItems != null && rawItems.isNotEmpty
                  ? '当前没有可展示的有效额度账户（未登录或无限额度账户已自动隐藏）'
                  : '当前没有可查询额度的已启用模型源',
              style: DesktopType.caption.copyWith(color: tokens.textMuted),
              textAlign: TextAlign.center,
            ),
          )
        else
          ConstrainedBox(
            constraints: const BoxConstraints(maxHeight: 340),
            child: SingleChildScrollView(
              primary: false,
              child: Column(
                crossAxisAlignment: CrossAxisAlignment.stretch,
                children: [
                  for (var idx = 0; idx < visibleItems.length; idx++) ...[
                    if (idx > 0) const SizedBox(height: 8),
                    _QuotaSummaryCard(
                      key: ValueKey(getQuotaItemKey(visibleItems[idx])),
                      item: visibleItems[idx],
                      followupsExhausted: _quotaFollowupsExhausted,
                      antigravityCount: antigravityCount,
                      codexCount: codexCount,
                    ),
                  ],
                ],
              ),
            ),
          ),
        const SizedBox(height: 10),
        DesktopButton(
          kind: DesktopButtonKind.secondary,
          height: 28,
          onPressed: () {
            widget.onClose();
            widget.onOpenUsage();
          },
          child: const Row(
            mainAxisAlignment: MainAxisAlignment.center,
            children: [
              DesktopIcon(DesktopGlyph.barChart3, size: 13),
              SizedBox(width: 6),
              Text('查看完整用量看板', style: DesktopType.caption),
            ],
          ),
        ),
      ],
    );
  }

  static String _formatBytes(int bytes) {
    if (bytes <= 0) return '0 B';
    const units = ['B', 'KB', 'MB', 'GB', 'TB'];
    var value = bytes.toDouble();
    var idx = 0;
    while (value >= 1024 && idx + 1 < units.length) {
      value /= 1024;
      idx++;
    }
    return '${value.toStringAsFixed(idx >= 3 ? 1 : 0)} ${units[idx]}';
  }
}

final class _MetricBar extends StatelessWidget {
  const _MetricBar({
    required this.label,
    required this.detail,
    required this.ratio,
    required this.tone,
    this.mutedDetail = false,
  });

  final String label;
  final String detail;
  final double ratio;
  final DesktopTone tone;
  final bool mutedDetail;

  @override
  Widget build(BuildContext context) {
    final tokens = RcodexDesktopTokens.of(context);
    final sem = tokens.semantic(tone);
    return Column(
      crossAxisAlignment: CrossAxisAlignment.stretch,
      children: [
        Row(
          children: [
            Expanded(
              child: Text(
                label,
                maxLines: 1,
                overflow: TextOverflow.ellipsis,
                style: DesktopType.caption.copyWith(
                  fontSize: 11.5,
                  color: mutedDetail
                      ? tokens.textPrimary
                      : tokens.textSecondary,
                ),
              ),
            ),
            if (detail.isNotEmpty)
              Text(
                detail,
                style: DesktopType.caption.copyWith(
                  fontSize: 11.5,
                  fontWeight: mutedDetail ? FontWeight.w400 : FontWeight.w500,
                  fontFeatures: DesktopType.figures,
                  color: mutedDetail ? tokens.textMuted : tokens.textPrimary,
                ),
              ),
          ],
        ),
        const SizedBox(height: 4),
        ClipRRect(
          borderRadius: BorderRadius.circular(DesktopRadius.pill),
          child: LinearProgressIndicator(
            value: ratio.clamp(0.0, 1.0),
            minHeight: 5,
            backgroundColor: tokens.muted,
            valueColor: AlwaysStoppedAnimation(sem.base),
          ),
        ),
      ],
    );
  }
}

final class _QuotaSummaryCard extends StatelessWidget {
  const _QuotaSummaryCard({
    super.key,
    required this.item,
    required this.antigravityCount,
    required this.codexCount,
    required this.followupsExhausted,
  });

  final ProviderQuotaSummaryItem item;
  final int antigravityCount;
  final int codexCount;
  final bool followupsExhausted;

  @override
  Widget build(BuildContext context) {
    final tokens = RcodexDesktopTokens.of(context);
    final danger = tokens.semantic(DesktopTone.danger);
    final success = tokens.semantic(DesktopTone.success);
    final account = resolveQuotaAccountDisplay(
      item,
      antigravityCount: antigravityCount,
      codexCount: codexCount,
    );
    final cacheState = getQuotaCacheState(item);
    final refreshing = cacheState.refreshing && !followupsExhausted;
    final checkedAgo = formatQuotaCheckedAgo(cacheState.checkedAt);
    final displayTitle = item.providerName.isNotEmpty
        ? item.providerName
        : item.providerId;
    final badgeText = switch (item.kind) {
      'rate-limits' =>
        item.planType?.isNotEmpty == true ? item.planType! : 'Codex',
      'balance' => '余额',
      'antigravity' =>
        item.antigravity?.tierName?.isNotEmpty == true
            ? item.antigravity!.tierName!
            : (item.antigravity?.version?.isNotEmpty == true
                  ? 'v${item.antigravity!.version}'
                  : 'agy'),
      _ => '未就绪',
    };

    return Container(
      padding: const EdgeInsets.all(10),
      decoration: BoxDecoration(
        color: tokens.muted.withValues(alpha: 0.45),
        borderRadius: BorderRadius.circular(DesktopRadius.lg),
      ),
      child: Column(
        crossAxisAlignment: CrossAxisAlignment.stretch,
        children: [
          Row(
            children: [
              Expanded(
                child: Row(
                  children: [
                    DesktopModelBrandIcon(
                      provider: item.providerType.isNotEmpty
                          ? item.providerType
                          : item.kind,
                      providerLabel: displayTitle,
                      size: 15,
                    ),
                    const SizedBox(width: 6),
                    Expanded(
                      child: Text(
                        displayTitle,
                        maxLines: 1,
                        overflow: TextOverflow.ellipsis,
                        style: DesktopType.caption.copyWith(
                          fontSize: 12,
                          fontWeight: FontWeight.w600,
                          color: tokens.textPrimary,
                        ),
                      ),
                    ),
                  ],
                ),
              ),
              const SizedBox(width: 8),
              DesktopBadge(
                badgeText,
                tone: DesktopTone.neutral,
                outlined: true,
              ),
            ],
          ),
          if (account.accountLabel.isNotEmpty || account.isActive) ...[
            const SizedBox(height: 6),
            Row(
              children: [
                Expanded(
                  child: Text(
                    account.accountLabel.isNotEmpty
                        ? account.accountLabel
                        : '默认账号',
                    maxLines: 1,
                    overflow: TextOverflow.ellipsis,
                    style: DesktopType.micro.copyWith(
                      fontSize: 11,
                      color: tokens.textMuted,
                    ),
                  ),
                ),
                if (account.isActive) ...[
                  const SizedBox(width: 6),
                  Row(
                    mainAxisSize: MainAxisSize.min,
                    children: [
                      DesktopIcon(
                        DesktopGlyph.check,
                        size: 11,
                        color: success.foreground,
                      ),
                      const SizedBox(width: 2),
                      Text(
                        '当前生效',
                        style: DesktopType.micro.copyWith(
                          fontSize: 11,
                          fontWeight: FontWeight.w500,
                          color: success.foreground,
                        ),
                      ),
                    ],
                  ),
                ],
              ],
            ),
          ],
          const SizedBox(height: 8),
          _buildBody(tokens, danger.foreground),
          if (checkedAgo.isNotEmpty ||
              cacheState.refreshing ||
              cacheState.stale) ...[
            const SizedBox(height: 8),
            Row(
              children: [
                Expanded(
                  child: Text(
                    checkedAgo.isNotEmpty
                        ? '更新于 $checkedAgo'
                        : (refreshing && !cacheState.stale ? '正在同步额度' : '缓存快照'),
                    maxLines: 1,
                    overflow: TextOverflow.ellipsis,
                    style: DesktopType.micro.copyWith(
                      fontSize: 10.5,
                      fontFeatures: DesktopType.figures,
                      color: tokens.textMuted,
                    ),
                  ),
                ),
                if (refreshing)
                  Row(
                    mainAxisSize: MainAxisSize.min,
                    children: [
                      const DesktopSpinner(size: 10),
                      const SizedBox(width: 4),
                      Text(
                        '刷新中',
                        style: DesktopType.micro.copyWith(
                          fontSize: 10.5,
                          color: tokens.textMuted,
                        ),
                      ),
                    ],
                  )
                else if (cacheState.stale || cacheState.refreshing)
                  Text(
                    '待刷新',
                    style: DesktopType.micro.copyWith(
                      fontSize: 10.5,
                      color: tokens.textMuted,
                    ),
                  ),
              ],
            ),
          ],
        ],
      ),
    );
  }

  Widget _buildBody(RcodexDesktopTokens tokens, Color dangerColor) {
    if (item.error != null && item.error!.isNotEmpty) {
      return Text(
        item.error!,
        style: DesktopType.micro.copyWith(fontSize: 11, color: dangerColor),
      );
    }
    if (item.kind == 'balance' && item.balance != null) {
      final balance = item.balance!;
      return Text(
        '剩余 ${formatQuotaMoney(balance.remaining, unit: balance.unit, symbol: balance.unitSymbol)} / ${formatQuotaMoney(balance.limit, unit: balance.unit, symbol: balance.unitSymbol)}',
        style: DesktopType.caption.copyWith(
          fontSize: 12,
          fontWeight: FontWeight.w500,
          fontFeatures: DesktopType.figures,
          color: tokens.textPrimary,
        ),
      );
    }
    if (item.kind == 'rate-limits' && item.effectiveHasSnapshot) {
      if (item.windows.isEmpty) {
        return Text(
          '已登录，暂无窗口限额数据',
          style: DesktopType.micro.copyWith(
            fontSize: 11,
            color: tokens.textMuted,
          ),
        );
      }
      return Column(
        crossAxisAlignment: CrossAxisAlignment.stretch,
        children: [
          for (var i = 0; i < item.windows.length; i++) ...[
            if (i > 0) const SizedBox(height: 8),
            _buildRateLimitWindow(item.windows[i]),
          ],
        ],
      );
    }
    if (item.kind == 'antigravity' && item.antigravity != null) {
      final agy = item.antigravity!;
      if (agy.groups.isEmpty) {
        return Text(
          agy.note?.isNotEmpty == true ? agy.note! : '已登录，暂无模型额度组',
          style: DesktopType.micro.copyWith(
            fontSize: 11,
            color: tokens.textMuted,
          ),
        );
      }
      return Column(
        crossAxisAlignment: CrossAxisAlignment.stretch,
        children: [
          for (var gi = 0; gi < agy.groups.length; gi++) ...[
            if (gi > 0) const SizedBox(height: 8),
            if (agy.groups[gi].name.isNotEmpty) ...[
              Text(
                agy.groups[gi].name,
                style: DesktopType.micro.copyWith(
                  fontSize: 11,
                  fontWeight: FontWeight.w500,
                  color: tokens.textMuted,
                ),
              ),
              const SizedBox(height: 4),
            ],
            for (var bi = 0; bi < agy.groups[gi].buckets.length; bi++) ...[
              if (bi > 0) const SizedBox(height: 6),
              _buildAntigravityBucket(agy.groups[gi].buckets[bi]),
            ],
          ],
        ],
      );
    }
    return Text(
      '请先完成授权登录或配置额度查询',
      style: DesktopType.micro.copyWith(fontSize: 11, color: tokens.textMuted),
    );
  }

  Widget _buildRateLimitWindow(ProviderQuotaRateLimitWindow win) {
    final used = clampQuotaPercent(win.usedPercent);
    final remaining = 100 - used;
    final mins = win.windowDurationMins;
    final winLabel = mins != null
        ? (mins >= 1440
              ? '${(mins / 1440).round()}d'
              : '${(mins / 60).round()}h')
        : (win.period == 'primary' ? '主窗口' : '次窗口');
    final reset = formatQuotaResetTime(win.resetsAt);
    final rightLabel = reset.isNotEmpty
        ? '重置 $reset'
        : (remaining >= 100 ? '满额' : '');
    return _MetricBar(
      label: '$winLabel · 剩余 $remaining%',
      detail: rightLabel,
      ratio: remaining / 100.0,
      tone: getRemainingQuotaTone(remaining),
      mutedDetail: true,
    );
  }

  Widget _buildAntigravityBucket(ProviderQuotaAntigravityBucket bucket) {
    final rem = clampQuotaPercent(bucket.remainingPercent);
    final wLabel = bucket.window == 'weekly'
        ? '周额度'
        : (bucket.window == '5h'
              ? '5h'
              : (bucket.window.isNotEmpty ? bucket.window : bucket.name));
    final reset = formatQuotaResetTime(bucket.resetTime);
    final rightLabel = reset.isNotEmpty
        ? '重置 $reset'
        : (rem >= 100 ? '满额' : '');
    return _MetricBar(
      label: '$wLabel · 剩余 $rem%',
      detail: rightLabel,
      ratio: rem / 100.0,
      tone: getRemainingQuotaTone(rem),
      mutedDetail: true,
    );
  }
}

/// 侧边栏底栏「外观偏好」288px 悬浮 Popover：外观模式 + 6 格主题色盘 + 提示音 + 语言。
final class PreferencesPopover extends StatefulWidget {
  const PreferencesPopover({
    super.key,
    required this.theme,
    required this.onTheme,
    required this.window,
    this.quotaStatusBarVisible = true,
    this.onQuotaStatusBarVisibleChanged,
    this.onOpenSettings,
  });

  final ThemeMode theme;
  final ValueChanged<ThemeMode> onTheme;
  final DesktopWindow? window;
  final bool quotaStatusBarVisible;
  final ValueChanged<bool>? onQuotaStatusBarVisibleChanged;
  final VoidCallback? onOpenSettings;

  @override
  State<PreferencesPopover> createState() => _PreferencesPopoverState();
}

final class _PreferencesPopoverState extends State<PreferencesPopover> {
  late final TextEditingController _hexController;

  static const _presets = [
    (DesktopAccent.graphite, '石墨', Color(0xFF1B1A18)),
    (DesktopAccent.blue, '海洋蓝', Color(0xFF2563EB)),
    (DesktopAccent.emerald, '翡翠绿', Color(0xFF008754)),
    (DesktopAccent.violet, '紫罗兰', Color(0xFF6F4DDE)),
    (DesktopAccent.amber, '琥珀橙', Color(0xFFBD5B00)),
  ];

  @override
  void initState() {
    super.initState();
    final initialColor = widget.window?.customColor ?? const Color(0xFF2563EB);
    final hex = initialColor
        .toARGB32()
        .toRadixString(16)
        .padLeft(8, '0')
        .substring(2)
        .toUpperCase();
    _hexController = TextEditingController(text: '#$hex');
  }

  @override
  void dispose() {
    _hexController.dispose();
    super.dispose();
  }

  void _applyHex(String raw) {
    final cleaned = raw.trim().replaceFirst('#', '');
    if (cleaned.length != 6) return;
    final parsed = int.tryParse(cleaned, radix: 16);
    if (parsed == null) return;
    widget.window?.setAccent(
      DesktopAccent.custom,
      customColor: Color(0xFF000000 | parsed),
    );
  }

  @override
  Widget build(BuildContext context) {
    final tokens = RcodexDesktopTokens.of(context);
    final win = widget.window;
    final currentAccent = win?.accent ?? DesktopAccent.graphite;
    final soundEnabled = win?.soundEnabled ?? true;
    final localeCode = win?.localeCode ?? 'zh';

    return Padding(
      padding: const EdgeInsets.all(12),
      child: Column(
        mainAxisSize: MainAxisSize.min,
        crossAxisAlignment: CrossAxisAlignment.stretch,
        children: [
          Text(
            '外观模式',
            style: DesktopType.micro.copyWith(color: tokens.textMuted),
          ),
          const SizedBox(height: 6),
          DesktopSegmentedControl<ThemeMode>(
            value: widget.theme,
            height: 28,
            expand: true,
            onChanged: widget.onTheme,
            options: const [
              (
                value: ThemeMode.light,
                label: '浅色',
                icon: DesktopIcon(DesktopGlyph.sun, size: 12),
              ),
              (
                value: ThemeMode.dark,
                label: '暗色',
                icon: DesktopIcon(DesktopGlyph.moon, size: 12),
              ),
              (
                value: ThemeMode.system,
                label: '系统',
                icon: DesktopIcon(DesktopGlyph.monitor, size: 12),
              ),
            ],
          ),
          const SizedBox(height: 12),
          Text(
            '主题强调色',
            style: DesktopType.micro.copyWith(color: tokens.textMuted),
          ),
          const SizedBox(height: 8),
          Row(
            mainAxisAlignment: MainAxisAlignment.spaceBetween,
            children: [
              for (final (accent, label, swatch) in _presets)
                Tooltip(
                  message: label,
                  child: MouseRegion(
                    cursor: SystemMouseCursors.click,
                    child: GestureDetector(
                      onTap: () => win?.setAccent(accent),
                      child: Container(
                        width: 28,
                        height: 28,
                        decoration: BoxDecoration(
                          color: swatch,
                          shape: BoxShape.circle,
                          border: currentAccent == accent
                              ? Border.all(
                                  color: tokens.textPrimary.withValues(alpha: 0.65),
                                  width: 1.5,
                                )
                              : null,
                        ),
                        child: currentAccent == accent
                            ? const Center(
                                child: DesktopIcon(
                                  DesktopGlyph.check,
                                  size: 13,
                                  color: Colors.white,
                                ),
                              )
                            : null,
                      ),
                    ),
                  ),
                ),
              Tooltip(
                message: '自定义强调色',
                child: MouseRegion(
                  cursor: SystemMouseCursors.click,
                  child: GestureDetector(
                    onTap: () => win?.setAccent(
                      DesktopAccent.custom,
                      customColor: win.customColor ?? const Color(0xFF2563EB),
                    ),
                    child: Container(
                      width: 28,
                      height: 28,
                      decoration: BoxDecoration(
                        shape: BoxShape.circle,
                        gradient: const SweepGradient(
                          colors: [
                            Color(0xFFEF4444),
                            Color(0xFFF59E0B),
                            Color(0xFF10B981),
                            Color(0xFF3B82F6),
                            Color(0xFF8B5CF6),
                            Color(0xFFEF4444),
                          ],
                        ),
                        border: currentAccent == DesktopAccent.custom
                            ? Border.all(
                                color: tokens.textPrimary.withValues(alpha: 0.65),
                                width: 1.5,
                              )
                            : null,
                      ),
                    ),
                  ),
                ),
              ),
            ],
          ),
          if (currentAccent == DesktopAccent.custom) ...[
            const SizedBox(height: 8),
            SizedBox(
              height: 30,
              child: TextField(
                controller: _hexController,
                style: DesktopType.code.copyWith(fontSize: 12),
                decoration: const InputDecoration(
                  hintText: '#2563EB',
                  contentPadding: EdgeInsets.symmetric(
                    horizontal: 8,
                    vertical: 4,
                  ),
                ),
                onSubmitted: _applyHex,
                onChanged: _applyHex,
              ),
            ),
          ],
          const SizedBox(height: 12),
          const Divider(),
          const SizedBox(height: 8),
          Row(
            children: [
              DesktopIcon(
                DesktopGlyph.volume2,
                size: 14,
                color: tokens.textSecondary,
              ),
              const SizedBox(width: 8),
              const Expanded(child: Text('提示音', style: DesktopType.caption)),
              DesktopSwitch(
                value: soundEnabled,
                onChanged: win == null
                    ? null
                    : (value) => win.setSoundEnabled(value),
              ),
            ],
          ),
          if (widget.onQuotaStatusBarVisibleChanged != null) ...[
            const SizedBox(height: 10),
            Row(
              children: [
                DesktopIcon(
                  DesktopGlyph.coins,
                  size: 14,
                  color: tokens.textSecondary,
                ),
                const SizedBox(width: 8),
                const Expanded(
                  child: Text('底部额度栏', style: DesktopType.caption),
                ),
                DesktopSwitch(
                  value: widget.quotaStatusBarVisible,
                  onChanged: widget.onQuotaStatusBarVisibleChanged,
                ),
              ],
            ),
          ],
          const SizedBox(height: 10),
          const Divider(),
          const SizedBox(height: 8),
          Row(
            children: [
              DesktopIcon(
                DesktopGlyph.languages,
                size: 14,
                color: tokens.textSecondary,
              ),
              const SizedBox(width: 8),
              const Text('语言', style: DesktopType.caption),
              const Spacer(),
              DesktopSegmentedControl<String>(
                value: localeCode,
                height: 26,
                onChanged: (code) => win?.setLocaleCode(code),
                options: const [
                  (value: 'zh', label: '中文', icon: null),
                  (value: 'en', label: 'EN', icon: null),
                ],
              ),
            ],
          ),
          if (widget.onOpenSettings != null) ...[
            const SizedBox(height: 10),
            const Divider(),
            const SizedBox(height: 6),
            Align(
              alignment: Alignment.centerLeft,
              child: DesktopButton(
                height: 26,
                padding: const EdgeInsets.symmetric(horizontal: 6),
                onPressed: widget.onOpenSettings,
                child: Text(
                  '更多外观与设置 →',
                  style: DesktopType.caption.copyWith(color: tokens.textMuted),
                ),
              ),
            ),
          ],
        ],
      ),
    );
  }
}
