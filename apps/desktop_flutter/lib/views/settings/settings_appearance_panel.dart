/// 外观与 UI 风格包面板（对齐 Wave 3 UI 1.2 与 UX 1.2）。
/// - **唯一硬编码色安全豁免项**：启用非默认风格包时置顶固定 `#18181B` / `#FFFFFF` 防锁死逃生条；
/// - 三联微缩主题卡（浅色/暗色/跟随系统）、5 强调色圆点 + 自定义 Hex 预览条；
/// - 官方与自定义风格包双色调网格、导入校验弹窗与删除确认（删激活包自动回退默认）。
library;

import 'dart:async';
import 'dart:convert';

import 'package:flutter/material.dart';
import 'package:flutter/services.dart';
import 'package:rcodex_protocol/models/ui_style_pack.dart';
import 'package:rcodex_protocol/services/gateway_api.dart';
import 'package:rcodex_ui_kit/rcodex_ui_kit.dart';

import '../../gateway/desktop_data.dart';
import '../../platform/desktop_window.dart';
import '../desktop_view_parts.dart';
import 'settings_appearance_cards.dart';
import 'ui_style_pack_import_dialog.dart';
import 'ui_style_pack_validator.dart';

final class SettingsAppearancePanel extends StatefulWidget {
  const SettingsAppearancePanel({
    super.key,
    required this.data,
    this.window,
    required this.themeMode,
    required this.onThemeModeChanged,
  });

  final DesktopData? data;
  final DesktopWindow? window;
  final ThemeMode themeMode;
  final ValueChanged<ThemeMode> onThemeModeChanged;

  @override
  State<SettingsAppearancePanel> createState() =>
      _SettingsAppearancePanelState();
}

final class _SettingsAppearancePanelState extends State<SettingsAppearancePanel> {
  String _activePackId = 'default';
  List<UiStylePackModel> _customPacks = const [];
  final _hexCtrl = TextEditingController(text: '#2563EB');
  bool _loading = false;
  bool _busy = false;
  String? _selectedAccentKey = 'graphite';

  static const _accentPresets = <(String, String, Color)>[
    ('graphite', '石墨', Color(0xFF1B1A18)),
    ('blue', '钴蓝', Color(0xFF2563EB)),
    ('emerald', '青翠', Color(0xFF008754)),
    ('violet', '暮紫', Color(0xFF6F4DDE)),
    ('amber', '琥珀', Color(0xFFBD5B00)),
  ];

  @override
  void initState() {
    super.initState();
    if (widget.data != null) unawaited(_loadPacks());
  }

  @override
  void didUpdateWidget(covariant SettingsAppearancePanel oldWidget) {
    super.didUpdateWidget(oldWidget);
    if (!identical(oldWidget.data, widget.data) && widget.data != null) {
      unawaited(_loadPacks());
    }
  }

  @override
  void dispose() {
    _hexCtrl.dispose();
    super.dispose();
  }

  Future<void> _loadPacks() async {
    final data = widget.data;
    if (data == null) return;
    setState(() => _loading = true);
    try {
      final res = await desktopSharedApi(data).fetchUiStylePacks(data.endpoint);
      if (!mounted || !identical(widget.data, data)) return;
      setState(() {
        _activePackId = res.activePackId;
        _customPacks = res.customPacks;
      });
    } catch (_) {
      // 风格包加载失败保持官方默认主题兜底，不阻塞外观设置。
    } finally {
      if (mounted) setState(() => _loading = false);
    }
  }

  List<UiStylePackModel> get _allPacks => [
    ...kOfficialUiStylePacks,
    ..._customPacks,
  ];

  UiStylePackModel get _activePack => _allPacks
      .where((p) => p.id == _activePackId)
      .firstOrNull ??
      kOfficialUiStylePacks.first;

  Future<void> _activatePack(String packId) async {
    if (_busy || packId == _activePackId) return;
    setState(() {
      _activePackId = packId;
      _busy = true;
    });
    final data = widget.data;
    if (data == null) {
      setState(() => _busy = false);
      return;
    }
    try {
      await desktopSharedApi(data).setActiveUiStylePack(data.endpoint, packId);
    } catch (_) {
      if (mounted) desktopToast(context, '已生效，云端偏好同步稍后重试');
    } finally {
      if (mounted) setState(() => _busy = false);
    }
  }

  Future<void> _importPack(UiStylePackModel pack) async {
    final data = widget.data;
    if (data == null) {
      setState(() {
        _customPacks = [
          ..._customPacks.where((p) => p.id != pack.id),
          pack,
        ];
        _activePackId = pack.id;
      });
      return;
    }
    final res = await desktopSharedApi(data)
        .importUiStylePack(data.endpoint, pack.toJson());
    if (!mounted) return;
    setState(() {
      _customPacks = [
        ..._customPacks.where((p) => p.id != res.pack.id),
        res.pack,
      ];
      _activePackId = res.activePackId;
    });
    desktopToast(context, '已导入风格包「${res.pack.name}」');
  }

  Future<void> _deleteCustomPack(UiStylePackModel pack) async {
    final tokens = RcodexDesktopTokens.of(context);
    final confirmed = await showDialog<bool>(
      context: context,
      builder: (ctx) => Dialog(
        backgroundColor: Colors.transparent,
        child: DesktopSurface(
          elevation: DesktopElevation.l4,
          radius: DesktopRadius.xxl,
          padding: const EdgeInsets.all(20),
          child: ConstrainedBox(
            constraints: const BoxConstraints(maxWidth: 400),
            child: Column(
              mainAxisSize: MainAxisSize.min,
              crossAxisAlignment: CrossAxisAlignment.stretch,
              children: [
                Text(
                  '删除风格包「${pack.name}」？',
                  style: DesktopType.title.copyWith(color: tokens.textPrimary),
                ),
                const SizedBox(height: 8),
                Text(
                  pack.id == _activePackId
                      ? '该风格包当前正在使用，删除后将自动平滑恢复至官方默认主题。'
                      : '删除后不可恢复，需要重新导入 JSON。',
                  style: DesktopType.caption.copyWith(
                    color: tokens.textSecondary,
                  ),
                ),
                const SizedBox(height: 18),
                Row(
                  mainAxisAlignment: MainAxisAlignment.end,
                  children: [
                    DesktopButton(
                      height: 32,
                      kind: DesktopButtonKind.secondary,
                      onPressed: () => Navigator.of(ctx).pop(false),
                      child: const Text('取消'),
                    ),
                    const SizedBox(width: 8),
                    DesktopButton(
                      height: 32,
                      kind: DesktopButtonKind.danger,
                      onPressed: () => Navigator.of(ctx).pop(true),
                      child: const Text('确认删除'),
                    ),
                  ],
                ),
              ],
            ),
          ),
        ),
      ),
    );
    if (confirmed != true || !mounted) return;
    final data = widget.data;
    final nextActive = pack.id == _activePackId ? 'default' : _activePackId;
    if (data != null) {
      try {
        final serverActive = await desktopSharedApi(data)
            .deleteUiStylePack(data.endpoint, pack.id);
        if (!mounted) return;
        setState(() {
          _customPacks = _customPacks.where((p) => p.id != pack.id).toList();
          _activePackId = serverActive;
        });
      } catch (err) {
        if (mounted) desktopToast(context, '删除失败：$err');
      }
    } else {
      setState(() {
        _customPacks = _customPacks.where((p) => p.id != pack.id).toList();
        _activePackId = nextActive;
      });
    }
  }

  void _copyTemplate() {
    final jsonText = const JsonEncoder.withIndent('  ').convert(
      kOfficialUiStylePacks.first.toJson()..['id'] = 'my-custom-theme',
    );
    unawaited(Clipboard.setData(ClipboardData(text: jsonText)));
    desktopToast(context, '已复制风格包模板 JSON');
  }

  DesktopAccent _resolveAccent(String key) => switch (key) {
    'blue' => DesktopAccent.blue,
    'emerald' => DesktopAccent.emerald,
    'violet' => DesktopAccent.violet,
    'amber' => DesktopAccent.amber,
    'custom' => DesktopAccent.custom,
    _ => DesktopAccent.graphite,
  };

  @override
  Widget build(BuildContext context) {
    final tokens = RcodexDesktopTokens.of(context);
    final activePack = _activePack;
    final showEscape = !activePack.isDefault;

    return Column(
      crossAxisAlignment: CrossAxisAlignment.stretch,
      children: [
        if (showEscape) ...[
          // 唯一硬编码色豁免项：防锁死高对比逃生条，不受异常风格包变量覆盖致盲。
          Container(
            padding: const EdgeInsets.symmetric(horizontal: 14, vertical: 10),
            decoration: BoxDecoration(
              color: const Color(0xFF18181B),
              borderRadius: BorderRadius.circular(12),
            ),
            child: Row(
              children: [
                Expanded(
                  child: Text(
                    '当前风格：${activePack.name}',
                    maxLines: 1,
                    overflow: TextOverflow.ellipsis,
                    style: DesktopType.caption.copyWith(
                      fontSize: 12.5,
                      fontWeight: FontWeight.w500,
                      color: const Color(0xFFFFFFFF),
                    ),
                  ),
                ),
                const SizedBox(width: 10),
                GestureDetector(
                  behavior: HitTestBehavior.opaque,
                  onTap: () => unawaited(_activatePack('default')),
                  child: Container(
                    height: 28,
                    padding: const EdgeInsets.symmetric(horizontal: 12),
                    decoration: BoxDecoration(
                      color: const Color(0xFFFFFFFF),
                      borderRadius: BorderRadius.circular(6),
                    ),
                    child: Center(
                      child: Text(
                        '恢复默认',
                        style: DesktopType.micro.copyWith(
                          color: const Color(0xFF141414),
                        ),
                      ),
                    ),
                  ),
                ),
              ],
            ),
          ),
          const SizedBox(height: 14),
        ],
        DesktopSurface(
          elevation: DesktopElevation.l2,
          radius: DesktopRadius.xxl,
          padding: const EdgeInsets.all(18),
          child: Column(
            crossAxisAlignment: CrossAxisAlignment.stretch,
            children: [
              Text(
                '主题模式',
                style: DesktopType.ui.copyWith(
                  fontWeight: FontWeight.w600,
                  color: tokens.textPrimary,
                ),
              ),
              const SizedBox(height: 10),
              Row(
                children: [
                  for (final (mode, label) in const [
                    (ThemeMode.light, '晨光浅色'),
                    (ThemeMode.dark, '暮色深色'),
                    (ThemeMode.system, '跟随系统'),
                  ]) ...[
                    Expanded(
                      child: SettingsThemeMiniCard(
                        label: label,
                        mode: mode,
                        selected: widget.themeMode == mode,
                        onTap: () => widget.onThemeModeChanged(mode),
                      ),
                    ),
                    if (mode != ThemeMode.system) const SizedBox(width: 10),
                  ],
                ],
              ),
              const SizedBox(height: 16),
              Divider(height: 1, color: tokens.borderSubtle),
              const SizedBox(height: 14),
              Text(
                '强调色预览',
                style: DesktopType.ui.copyWith(
                  fontWeight: FontWeight.w600,
                  color: tokens.textPrimary,
                ),
              ),
              const SizedBox(height: 10),
              Wrap(
                spacing: 10,
                runSpacing: 8,
                crossAxisAlignment: WrapCrossAlignment.center,
                children: [
                  for (final (key, label, swatch) in _accentPresets)
                    Tooltip(
                      message: label,
                      child: GestureDetector(
                        onTap: () {
                          setState(() => _selectedAccentKey = key);
                          widget.window?.setAccent(_resolveAccent(key));
                        },
                        child: Container(
                          width: 24,
                          height: 24,
                          decoration: BoxDecoration(
                            shape: BoxShape.circle,
                            color: swatch,
                            border: _selectedAccentKey == key
                                ? Border.all(color: tokens.primary, width: 2)
                                : null,
                          ),
                        ),
                      ),
                    ),
                  SizedBox(
                    width: 96,
                    height: 30,
                    child: TextField(
                      controller: _hexCtrl,
                      onChanged: (v) {
                        final parsed = parseStylePackHexColor(v);
                        if (parsed != null) {
                          setState(() => _selectedAccentKey = 'custom');
                          widget.window?.setAccent(
                            DesktopAccent.custom,
                            customColor: parsed,
                          );
                        }
                      },
                      style: DesktopType.code.copyWith(fontSize: 11.5),
                      decoration: const InputDecoration(
                        hintText: '#2563EB',
                        isDense: true,
                        contentPadding: EdgeInsets.symmetric(
                          horizontal: 8,
                          vertical: 6,
                        ),
                      ),
                    ),
                  ),
                ],
              ),
            ],
          ),
        ),
        const SizedBox(height: 16),
        Row(
          children: [
            Expanded(
              child: Text(
                '界面风格包',
                style: DesktopType.ui.copyWith(
                  fontWeight: FontWeight.w600,
                  color: tokens.textPrimary,
                ),
              ),
            ),
            if (showEscape) ...[
              DesktopButton(
                height: 28,
                kind: DesktopButtonKind.ghost,
                onPressed: () => unawaited(_activatePack('default')),
                child: const Text('恢复默认'),
              ),
              const SizedBox(width: 6),
            ],
            DesktopButton(
              height: 28,
              kind: DesktopButtonKind.secondary,
              onPressed: _copyTemplate,
              child: const Text('导出模板'),
            ),
            const SizedBox(width: 6),
            DesktopButton(
              height: 28,
              kind: DesktopButtonKind.secondary,
              onPressed: () => unawaited(
                UiStylePackImportDialog.show(context, onImport: _importPack),
              ),
              child: const Text('+ 导入风格'),
            ),
          ],
        ),
        const SizedBox(height: 10),
        if (_loading && _customPacks.isEmpty)
          const DesktopLoading(rows: 2)
        else
          LayoutBuilder(
            builder: (context, constraints) {
              final cols = constraints.maxWidth >= 560 ? 3 : 2;
              return Wrap(
                spacing: 10,
                runSpacing: 10,
                children: [
                  for (final pack in _allPacks)
                    SizedBox(
                      width:
                          (constraints.maxWidth - 10 * (cols - 1)) / cols - 0.5,
                      child: SettingsStylePackCard(
                        pack: pack,
                        selected: pack.id == _activePackId,
                        onTap: () => unawaited(_activatePack(pack.id)),
                        onDelete: pack.builtin
                            ? null
                            : () => unawaited(_deleteCustomPack(pack)),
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
