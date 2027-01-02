import 'dart:async';

import 'package:flutter/material.dart';
import 'package:rcodex_protocol/models/runtime_model_catalog.dart';
import 'package:rcodex_ui_kit/rcodex_ui_kit.dart';

import '../gateway/desktop_data.dart';
import 'sessions/session_draft_popover.dart';

/// 模型选择器选中值（CR-05）。
@immutable
final class DesktopModelPickerValue {
  const DesktopModelPickerValue({
    required this.provider,
    this.providerConfigId,
    required this.model,
    this.reasoningEffort,
    this.serviceTier,
  });

  final String provider;
  final String? providerConfigId;
  final String model;
  final String? reasoningEffort;
  final String? serviceTier;

  DesktopModelPickerValue copyWith({
    String? provider,
    Object? providerConfigId = _unchanged,
    String? model,
    Object? reasoningEffort = _unchanged,
    Object? serviceTier = _unchanged,
  }) => DesktopModelPickerValue(
    provider: provider ?? this.provider,
    providerConfigId: identical(providerConfigId, _unchanged)
        ? this.providerConfigId
        : providerConfigId as String?,
    model: model ?? this.model,
    reasoningEffort: identical(reasoningEffort, _unchanged)
        ? this.reasoningEffort
        : reasoningEffort as String?,
    serviceTier: identical(serviceTier, _unchanged)
        ? this.serviceTier
        : serviceTier as String?,
  );
}

const Object _unchanged = Object();

/// 会话模型缓存：按 endpoint 缓存，避免每次打开 Popover 重复请求。
final class DesktopModelCatalogCache {
  DesktopModelCatalogCache._();

  static final Map<String, RuntimeModelCatalogModel> _cache = {};

  static RuntimeModelCatalogModel? get(DesktopData data) =>
      _cache[data.endpoint.baseUrl];

  static Future<RuntimeModelCatalogModel> fetch(
    DesktopData data, {
    bool force = false,
  }) async {
    final key = data.endpoint.baseUrl;
    if (!force && _cache.containsKey(key)) {
      return _cache[key]!;
    }
    final catalog = await data.api.fetchRuntimeModels(data.endpoint);
    if (_cache.length >= 8) _cache.remove(_cache.keys.first);
    _cache[key] = catalog;
    return catalog;
  }

  static void clear() => _cache.clear();
}

enum DesktopModelPickerTriggerVariant { ghost, outline, field, launcherPill }

/// 真实 Gateway 模型选择器 Popover（CR-05）：
/// - 从 `GET /models` 拉取服务商与模型目录（无硬编码列表）；
/// - 336px 宽圆角浮层：搜索过滤 + 排他手风琴分组 + 底部星光滑轨推理强度与 Fast 开关。
final class DesktopModelPickerPopover extends StatefulWidget {
  const DesktopModelPickerPopover({
    super.key,
    required this.data,
    required this.value,
    required this.onChanged,
    this.lockedProvider,
    this.lockedProviderConfigId,
    this.disabled = false,
    this.showRuntimeControls = true,
    this.showServiceTier = true,
    this.openUpward = true,
    this.placeholder,
    this.triggerVariant = DesktopModelPickerTriggerVariant.ghost,
    this.inlineRuntimeControls = false,
    this.draftCatalog,
    this.executorLabel,
    this.executorPanel,
    this.onModelChosen,
    this.onDismiss,
  });

  final DesktopData? data;
  final DesktopModelPickerValue value;
  final ValueChanged<DesktopModelPickerValue> onChanged;
  final String? lockedProvider;
  final String? lockedProviderConfigId;
  final bool disabled;
  final bool showRuntimeControls;
  final bool showServiceTier;
  final bool openUpward;
  final String? placeholder;
  final DesktopModelPickerTriggerVariant triggerVariant;
  final bool inlineRuntimeControls;
  final RuntimeModelCatalogModel? draftCatalog;
  final Widget? executorLabel;
  final VoidCallback? onModelChosen;
  final Widget Function(VoidCallback close, Widget models)? executorPanel;
  final VoidCallback? onDismiss;

  @override
  State<DesktopModelPickerPopover> createState() =>
      _DesktopModelPickerPopoverState();
}

final class _DesktopModelPickerPopoverState
    extends State<DesktopModelPickerPopover> {
  RuntimeModelCatalogModel? _catalog;
  bool _loading = false;
  String? _error;
  String _query = '';
  String? _expandedKey;

  @override
  void initState() {
    super.initState();
    final data = widget.data;
    if (data != null) {
      _catalog = DesktopModelCatalogCache.get(data);
      if (_catalog == null) unawaited(_loadCatalog());
    }
  }

  @override
  void didUpdateWidget(covariant DesktopModelPickerPopover oldWidget) {
    super.didUpdateWidget(oldWidget);
    if (!identical(oldWidget.data, widget.data)) {
      final data = widget.data;
      _catalog = data == null ? null : DesktopModelCatalogCache.get(data);
      _error = null;
      if (data != null && _catalog == null) {
        unawaited(_loadCatalog());
      }
    }
  }

  Future<void> _loadCatalog({bool force = false}) async {
    final data = widget.data;
    if (data == null || _loading) return;
    setState(() {
      _loading = true;
      _error = null;
    });
    try {
      final catalog = await DesktopModelCatalogCache.fetch(data, force: force);
      if (!mounted) return;
      setState(() {
        _catalog = catalog;
        _loading = false;
      });
    } catch (_) {
      if (!mounted) return;
      setState(() {
        _loading = false;
        _error = '无法加载模型目录';
      });
    }
  }

  List<
    ({
      String key,
      RuntimeModelProviderModel provider,
      List<RuntimeModelOptionModel> models,
    })
  >
  _scopedProviders() {
    final providers =
        ((widget.draftCatalog ?? _catalog)?.providers ??
                const <RuntimeModelProviderModel>[])
            .where((p) => p.enabled)
            .toList(growable: false);
    var scoped = providers;
    if (widget.lockedProviderConfigId?.trim().isNotEmpty == true) {
      final exact = providers
          .where((p) => p.providerConfigId == widget.lockedProviderConfigId)
          .toList(growable: false);
      if (exact.isNotEmpty) scoped = exact;
    } else if (widget.lockedProvider?.trim().isNotEmpty == true) {
      final matched = providers
          .where((p) => p.provider == widget.lockedProvider)
          .toList(growable: false);
      if (matched.isNotEmpty) scoped = matched;
    }

    final seen = <String, int>{};
    final out =
        <
          ({
            String key,
            RuntimeModelProviderModel provider,
            List<RuntimeModelOptionModel> models,
          })
        >[];
    for (var i = 0; i < scoped.length; i++) {
      final p = scoped[i];
      final base = p.providerConfigId?.isNotEmpty == true
          ? '${p.provider}:${p.providerConfigId}'
          : '${p.provider}:${p.label.isNotEmpty ? p.label : i}';
      final count = seen[base] ?? 0;
      seen[base] = count + 1;
      final key = count == 0 ? base : '$base#$count';
      out.add((key: key, provider: p, models: p.models));
    }
    return out;
  }

  List<DesktopReasoningOption> _effortOptionsFor(
    RuntimeModelOptionModel? model,
  ) {
    if (model == null) return const [];
    final efforts = model.supportedReasoningEfforts;
    if (efforts.isEmpty) return const [];
    return [
      for (final id in efforts)
        DesktopReasoningOption(
          value: id,
          label:
              model.reasoningEffortLabels[id] ?? kDesktopEffortLabels[id] ?? id,
        ),
    ];
  }

  bool _supportsFast(
    RuntimeModelOptionModel? model,
    RuntimeModelProviderModel? provider,
  ) {
    if (model != null && model.supportedServiceTiers.isNotEmpty) {
      return model.supportedServiceTiers.contains('fast');
    }
    return provider?.capabilities.runtimeConfig.serviceTier ?? false;
  }

  bool _matchesProvider(RuntimeModelProviderModel provider) =>
      (widget.value.providerConfigId?.isNotEmpty ?? false)
      ? provider.providerConfigId == widget.value.providerConfigId
      : provider.provider == widget.value.provider;

  RuntimeModelProviderModel? get _activeProvider =>
      (widget.draftCatalog ?? _catalog)?.providers
          .where((provider) => provider.enabled && _matchesProvider(provider))
          .firstOrNull;

  Widget _runtimeControls(VoidCallback refreshLocal) {
    final tokens = RcodexDesktopTokens.of(context);
    final activeProvider = _activeProvider;
    final activeModel = activeProvider?.models
        .where((m) => m.id == widget.value.model)
        .firstOrNull;
    final effortOptions = _effortOptionsFor(activeModel);
    final currentEffortIdx = effortOptions.indexWhere(
      (opt) => opt.value == (widget.value.reasoningEffort ?? ''),
    );
    final effectiveEffortIdx = currentEffortIdx >= 0 ? currentEffortIdx : 0;
    final fastSupported =
        widget.showServiceTier && _supportsFast(activeModel, activeProvider);
    final fastEnabled = widget.value.serviceTier == 'fast';

    if (effortOptions.isEmpty && !fastSupported) return const SizedBox.shrink();
    return Column(
      mainAxisSize: MainAxisSize.min,
      crossAxisAlignment: CrossAxisAlignment.stretch,
      children: [
        const SizedBox(height: 8),
        if (!widget.inlineRuntimeControls) ...[
          Divider(height: 1, color: tokens.borderSubtle),
          const SizedBox(height: 8),
        ],
        if (effortOptions.isNotEmpty) ...[
          Row(
            children: [
              Text(
                '推理强度',
                style: DesktopType.micro.copyWith(color: tokens.textMuted),
              ),
              const Spacer(),
              Text(
                effortOptions[effectiveEffortIdx].label,
                style: DesktopType.micro.copyWith(
                  fontWeight: FontWeight.w600,
                  color: tokens.textPrimary,
                ),
              ),
            ],
          ),
          const SizedBox(height: 6),
          DesktopReasoningEffortSlider(
            options: effortOptions,
            currentIndex: effectiveEffortIdx,
            fastEnabled: fastEnabled,
            onCommitIndex: (idx) {
              final picked = effortOptions[idx].value;
              widget.onChanged(widget.value.copyWith(reasoningEffort: picked));
              refreshLocal();
            },
          ),
        ],
        if (fastSupported) ...[
          const SizedBox(height: 8),
          Row(
            children: [
              Expanded(
                child: Text(
                  'Fast 加速模式',
                  style: DesktopType.caption.copyWith(
                    fontWeight: FontWeight.w500,
                  ),
                ),
              ),
              DesktopSwitch(
                value: fastEnabled,
                onChanged: (next) {
                  widget.onChanged(
                    widget.value.copyWith(serviceTier: next ? 'fast' : null),
                  );
                  refreshLocal();
                },
              ),
            ],
          ),
        ],
      ],
    );
  }

  @override
  Widget build(BuildContext context) {
    final tokens = RcodexDesktopTokens.of(context);
    final effortLabel = formatDesktopReasoningEffortLabel(
      widget.value.reasoningEffort,
    );
    final isFast = widget.value.serviceTier == 'fast';
    final unset =
        (widget.placeholder?.isNotEmpty ?? false) &&
        widget.value.provider.trim().isEmpty &&
        (widget.value.providerConfigId?.trim().isEmpty ?? true) &&
        widget.value.model.trim().isEmpty;
    final ghost =
        widget.triggerVariant == DesktopModelPickerTriggerVariant.ghost;
    final field =
        widget.triggerVariant == DesktopModelPickerTriggerVariant.field;
    final providerLabel = !ghost && !unset ? _activeProvider?.label : null;
    final showTags =
        widget.showRuntimeControls && !widget.inlineRuntimeControls && !unset;
    final displayModel = unset
        ? widget.placeholder!
        : widget.value.model.trim().isEmpty
        ? '默认模型'
        : widget.value.model.trim();

    if (widget.triggerVariant ==
        DesktopModelPickerTriggerVariant.launcherPill) {
      final option = _activeProvider?.models
          .where((m) => m.id == widget.value.model)
          .firstOrNull;
      final label = option?.label.isNotEmpty == true
          ? option!.label
          : displayModel;
      return SessionDraftPopover(
        width: widget.executorPanel == null ? 336 : 396,
        onClose: widget.onDismiss,
        panel: (close) {
          final models = _buildPopoverBody(context, close);
          return widget.executorPanel?.call(close, models) ?? models;
        },
        trigger: (open) => LayoutBuilder(
          builder: (context, box) {
            final compact = box.maxWidth < 190;
            final tint = tokens.dark ? Colors.white : tokens.textPrimary;
            return Material(
              color: tint.withValues(alpha: tokens.dark ? .05 : .045),
              borderRadius: BorderRadius.circular(9),
              clipBehavior: Clip.antiAlias,
              child: InkWell(
                hoverColor: tint.withValues(alpha: .03),
                onTap: widget.disabled
                    ? null
                    : () {
                        _query = '';
                        final groups = _scopedProviders();
                        _expandedKey =
                            groups
                                .where((g) => _matchesProvider(g.provider))
                                .firstOrNull
                                ?.key ??
                            groups.firstOrNull?.key;
                        open();
                      },
                child: Container(
                  height: 30,
                  constraints: const BoxConstraints(maxWidth: 280),
                  padding: const EdgeInsets.only(left: 8, right: 10),
                  child: Row(
                    mainAxisSize: MainAxisSize.min,
                    children: [
                      if (widget.executorLabel case final label?)
                        Flexible(child: label)
                      else ...[
                        if (box.maxWidth >= 60) ...[
                          DesktopModelBrandIcon(
                            modelId: widget.value.model,
                            provider: widget.value.provider,
                            size: 14,
                          ),
                          const SizedBox(width: 6),
                        ],
                        Flexible(
                          child: Text(
                            label,
                            maxLines: 1,
                            overflow: TextOverflow.ellipsis,
                            style: DesktopType.caption.copyWith(
                              fontSize: 12.5,
                              fontWeight: FontWeight.w500,
                            ),
                          ),
                        ),
                        if (!compact && effortLabel != null)
                          Text(
                            ' · $effortLabel',
                            style: DesktopType.micro.copyWith(
                              fontSize: 11,
                              color: tokens.textMuted,
                            ),
                          ),
                        if (!compact && isFast)
                          DesktopIcon(
                            DesktopGlyph.zap,
                            size: 12,
                            color: tokens.brandDot,
                          ),
                      ],
                      if (box.maxWidth >= 40) ...[
                        const SizedBox(width: 6),
                        DesktopIcon(
                          DesktopGlyph.chevron,
                          size: 12,
                          color: tokens.textMuted,
                        ),
                      ],
                    ],
                  ),
                ),
              ),
            );
          },
        ),
      );
    }

    final popover = DesktopPopover(
      width: 336,
      targetAnchor: widget.openUpward
          ? Alignment.topLeft
          : Alignment.bottomLeft,
      followerAnchor: widget.openUpward
          ? Alignment.bottomLeft
          : Alignment.topLeft,
      offset: Offset(0, widget.openUpward ? -6 : 6),
      triggerBuilder: (context, toggle, open) => DesktopButton(
        kind: ghost ? DesktopButtonKind.ghost : DesktopButtonKind.secondary,
        height: ghost ? 26 : (field ? 36 : 30),
        selected: open,
        padding: const EdgeInsets.symmetric(horizontal: 8),
        onPressed: widget.disabled
            ? null
            : () {
                if (!open && widget.data != null) {
                  _query = '';
                  final scoped = _scopedProviders();
                  final active = scoped
                      .where((entry) => _matchesProvider(entry.provider))
                      .firstOrNull;
                  _expandedKey = active?.key ?? scoped.firstOrNull?.key;
                  if (_catalog == null) unawaited(_loadCatalog());
                }
                toggle();
              },
        child: Row(
          mainAxisSize: field ? MainAxisSize.max : MainAxisSize.min,
          children: [
            if (!unset) ...[
              DesktopModelBrandIcon(
                modelId: widget.value.model,
                provider: widget.value.provider,
                size: 14,
              ),
              const SizedBox(width: 5),
            ],
            Flexible(
              fit: field ? FlexFit.tight : FlexFit.loose,
              child: ConstrainedBox(
                constraints: BoxConstraints(
                  maxWidth: field
                      ? double.infinity
                      : ghost
                      ? 148
                      : 320,
                ),
                child: Text(
                  displayModel,
                  maxLines: 1,
                  style: unset
                      ? DesktopType.caption.copyWith(color: tokens.textMuted)
                      : DesktopType.caption,
                  overflow: TextOverflow.ellipsis,
                ),
              ),
            ),
            if (providerLabel != null && providerLabel.isNotEmpty) ...[
              const SizedBox(width: 6),
              ConstrainedBox(
                constraints: const BoxConstraints(maxWidth: 96),
                child: Text(
                  providerLabel,
                  style: DesktopType.micro,
                  maxLines: 1,
                  overflow: TextOverflow.ellipsis,
                ),
              ),
            ],
            if (showTags && effortLabel != null) ...[
              const SizedBox(width: 4),
              Container(
                padding: const EdgeInsets.symmetric(horizontal: 5, vertical: 1),
                decoration: BoxDecoration(
                  color: tokens.muted,
                  borderRadius: BorderRadius.circular(4),
                ),
                child: Text(
                  effortLabel,
                  style: DesktopType.micro.copyWith(
                    fontSize: 10.5,
                    color: tokens.textMuted,
                  ),
                ),
              ),
            ],
            if (showTags && isFast) ...[
              const SizedBox(width: 4),
              Text(
                'Fast',
                style: DesktopType.micro.copyWith(
                  color: tokens.primary,
                  fontWeight: FontWeight.w600,
                ),
              ),
            ],
            const SizedBox(width: 3),
            const DesktopIcon(DesktopGlyph.chevron, size: 11),
          ],
        ),
      ),
      contentBuilder: (context, close) => _buildPopoverBody(context, close),
    );
    if (!widget.inlineRuntimeControls || !widget.showRuntimeControls) {
      return popover;
    }
    return ConstrainedBox(
      constraints: BoxConstraints(maxWidth: field ? double.infinity : 420),
      child: Column(
        mainAxisSize: MainAxisSize.min,
        crossAxisAlignment: field
            ? CrossAxisAlignment.stretch
            : CrossAxisAlignment.start,
        children: [
          popover,
          IgnorePointer(
            ignoring: widget.disabled,
            child: _runtimeControls(() {}),
          ),
        ],
      ),
    );
  }

  Widget _buildPopoverBody(BuildContext context, VoidCallback close) {
    final tokens = RcodexDesktopTokens.of(context);
    final scoped = _scopedProviders();
    final q = _query.trim().toLowerCase();
    final filtered = scoped
        .map((entry) {
          final models = entry.models
              .where(
                (m) =>
                    q.isEmpty ||
                    m.id.toLowerCase().contains(q) ||
                    m.label.toLowerCase().contains(q) ||
                    entry.provider.label.toLowerCase().contains(q),
              )
              .toList(growable: false);
          return (key: entry.key, provider: entry.provider, models: models);
        })
        .where((e) => e.models.isNotEmpty)
        .toList(growable: false);

    return StatefulBuilder(
      builder: (context, setPopoverState) {
        void refreshLocal() {
          if (mounted) setState(() {});
          setPopoverState(() {});
        }

        return Padding(
          padding: const EdgeInsets.all(10),
          child: Column(
            mainAxisSize: MainAxisSize.min,
            crossAxisAlignment: CrossAxisAlignment.stretch,
            children: [
              Row(
                children: [
                  Expanded(
                    child: SizedBox(
                      height: 30,
                      child: TextField(
                        autofocus: widget.draftCatalog != null,
                        onChanged: (text) {
                          _query = text;
                          refreshLocal();
                        },
                        style: DesktopType.caption,
                        decoration: InputDecoration(
                          hintText: widget.draftCatalog != null
                              ? '搜索模型或模型源…'
                              : '搜索模型或服务商…',
                          prefixIcon: const Padding(
                            padding: EdgeInsets.only(left: 8, right: 6),
                            child: DesktopIcon(DesktopGlyph.search, size: 13),
                          ),
                          prefixIconConstraints: const BoxConstraints(
                            minWidth: 26,
                            minHeight: 26,
                          ),
                        ),
                      ),
                    ),
                  ),
                  if (widget.data != null) ...[
                    const SizedBox(width: 6),
                    DesktopButton(
                      tooltip: '刷新模型目录',
                      height: 30,
                      padding: const EdgeInsets.symmetric(horizontal: 6),
                      onPressed: _loading
                          ? null
                          : () => unawaited(
                              _loadCatalog(
                                force: true,
                              ).then((_) => refreshLocal()),
                            ),
                      child: _loading
                          ? const DesktopSpinner(size: 12)
                          : const DesktopIcon(DesktopGlyph.refresh, size: 13),
                    ),
                  ],
                ],
              ),
              const SizedBox(height: 8),
              ConstrainedBox(
                constraints: const BoxConstraints(maxHeight: 260),
                child: _loading && _catalog == null
                    ? const Padding(
                        padding: EdgeInsets.symmetric(vertical: 20),
                        child: Center(child: DesktopSpinner(size: 16)),
                      )
                    : _error != null && filtered.isEmpty
                    ? Padding(
                        padding: const EdgeInsets.symmetric(vertical: 16),
                        child: Text(
                          _error!,
                          textAlign: TextAlign.center,
                          style: DesktopType.caption.copyWith(
                            color: tokens.textMuted,
                          ),
                        ),
                      )
                    : filtered.isEmpty
                    ? Padding(
                        padding: const EdgeInsets.symmetric(vertical: 16),
                        child: Text(
                          '暂无匹配的可用模型',
                          textAlign: TextAlign.center,
                          style: DesktopType.caption.copyWith(
                            color: tokens.textMuted,
                          ),
                        ),
                      )
                    : ListView(
                        shrinkWrap: true,
                        children: [
                          for (final group in filtered) ...[
                            _ProviderAccordionHeader(
                              provider: group.provider.provider,
                              label: group.provider.label,
                              count: group.models.length,
                              expanded:
                                  q.isNotEmpty || _expandedKey == group.key,
                              onTap: () {
                                _expandedKey = _expandedKey == group.key
                                    ? null
                                    : group.key;
                                refreshLocal();
                              },
                            ),
                            if (q.isNotEmpty || _expandedKey == group.key)
                              for (final model in group.models)
                                _ModelOptionRow(
                                  model: model,
                                  provider: group.provider.provider,
                                  providerLabel: group.provider.label,
                                  selected:
                                      (widget.draftCatalog == null ||
                                          _matchesProvider(group.provider)) &&
                                      model.id == widget.value.model &&
                                      (group.provider.providerConfigId ==
                                              null ||
                                          widget.value.providerConfigId ==
                                              null ||
                                          group.provider.providerConfigId ==
                                              widget.value.providerConfigId),
                                  onTap: () {
                                    final nextEffort =
                                        model.supportedReasoningEfforts
                                            .contains(
                                              widget.value.reasoningEffort,
                                            )
                                        ? widget.value.reasoningEffort
                                        : widget.executorPanel != null
                                        ? null
                                        : (model.defaultReasoningEffort ??
                                              model
                                                  .supportedReasoningEfforts
                                                  .firstOrNull);
                                    widget.onChanged(
                                      DesktopModelPickerValue(
                                        provider: group.provider.provider,
                                        providerConfigId:
                                            group.provider.providerConfigId,
                                        model: model.id,
                                        reasoningEffort:
                                            widget.showRuntimeControls
                                            ? nextEffort
                                            : null,
                                        serviceTier:
                                            widget.showRuntimeControls &&
                                                _supportsFast(
                                                  model,
                                                  group.provider,
                                                )
                                            ? widget.value.serviceTier
                                            : null,
                                      ),
                                    );
                                    widget.onModelChosen?.call();
                                    close();
                                  },
                                ),
                          ],
                        ],
                      ),
              ),
              if (widget.showRuntimeControls && !widget.inlineRuntimeControls)
                _runtimeControls(refreshLocal),
            ],
          ),
        );
      },
    );
  }
}

final class _ProviderAccordionHeader extends StatelessWidget {
  const _ProviderAccordionHeader({
    this.provider,
    required this.label,
    required this.count,
    required this.expanded,
    required this.onTap,
  });

  final String? provider;
  final String label;
  final int count;
  final bool expanded;
  final VoidCallback onTap;

  @override
  Widget build(BuildContext context) {
    final tokens = RcodexDesktopTokens.of(context);
    return InkWell(
      onTap: onTap,
      borderRadius: BorderRadius.circular(DesktopRadius.sm),
      child: Padding(
        padding: const EdgeInsets.symmetric(horizontal: 6, vertical: 6),
        child: Row(
          children: [
            DesktopIcon(
              expanded ? DesktopGlyph.chevron : DesktopGlyph.chevronRight,
              size: 12,
              color: tokens.textMuted,
            ),
            const SizedBox(width: 6),
            DesktopModelBrandIcon(
              provider: provider,
              providerLabel: label,
              size: 13,
            ),
            const SizedBox(width: 6),
            Expanded(
              child: Text(
                label,
                maxLines: 1,
                overflow: TextOverflow.ellipsis,
                style: DesktopType.caption.copyWith(
                  fontWeight: FontWeight.w600,
                  color: tokens.textSecondary,
                ),
              ),
            ),
            DesktopBadge('$count'),
          ],
        ),
      ),
    );
  }
}

final class _ModelOptionRow extends StatelessWidget {
  const _ModelOptionRow({
    required this.model,
    this.provider,
    this.providerLabel,
    required this.selected,
    required this.onTap,
  });

  final RuntimeModelOptionModel model;
  final String? provider;
  final String? providerLabel;
  final bool selected;
  final VoidCallback onTap;

  @override
  Widget build(BuildContext context) {
    final tokens = RcodexDesktopTokens.of(context);
    return InkWell(
      onTap: onTap,
      borderRadius: BorderRadius.circular(DesktopRadius.sm),
      child: Container(
        margin: const EdgeInsets.only(left: 12, bottom: 2),
        padding: const EdgeInsets.symmetric(horizontal: 8, vertical: 6),
        decoration: BoxDecoration(
          color: selected ? tokens.sidebarActive : Colors.transparent,
          borderRadius: BorderRadius.circular(DesktopRadius.sm),
        ),
        child: Row(
          children: [
            DesktopModelBrandIcon(
              modelId: model.id,
              provider: provider,
              providerLabel: providerLabel,
              size: 13,
            ),
            const SizedBox(width: 6),
            Expanded(
              child: Text(
                model.label.isNotEmpty ? model.label : model.id,
                maxLines: 1,
                overflow: TextOverflow.ellipsis,
                style: DesktopType.caption.copyWith(
                  fontFamily: DesktopType.code.fontFamily,
                  fontWeight: selected ? FontWeight.w600 : FontWeight.w400,
                ),
              ),
            ),
            if (selected)
              DesktopIcon(DesktopGlyph.check, size: 13, color: tokens.brandDot),
          ],
        ),
      ),
    );
  }
}
