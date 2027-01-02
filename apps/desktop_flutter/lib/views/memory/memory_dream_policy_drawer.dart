/// 记忆整理策略抽屉（宽 460px 三段式右侧滑出，1:1 对齐 Console memory-dream-policy-drawer.tsx）。
/// - 4 组 9 项配置（定时/增量/仅空闲、灰区+自动合并双阈值滑块实时联动预览、最大簇数/模型/预算/保留天数、作用域多选）；
/// - 吸底「恢复默认」与「保存设置」。
library;

import 'package:flutter/material.dart';
import 'package:rcodex_ui_kit/rcodex_ui_kit.dart';

import 'memory_v2_models.dart';

const _kAllScopes = <({String id, String label})>[
  (id: 'project', label: '项目共享'),
  (id: 'group', label: '协作群'),
  (id: 'bot_project', label: 'Bot × 项目'),
  (id: 'bot_global', label: 'Bot 通用'),
  (id: 'user', label: '用户全局'),
];

final class DreamPolicyDrawer extends StatefulWidget {
  const DreamPolicyDrawer({
    super.key,
    required this.config,
    required this.availableModels,
    required this.client,
    required this.onClose,
    required this.onSaved,
    required this.onPreviewThresholds,
  });

  final DreamConfigModel config;
  final List<String> availableModels;
  final MemoryV2Client client;
  final VoidCallback onClose;
  final VoidCallback onSaved;
  final void Function(double grayZoneMin, double autoMergeMin)
      onPreviewThresholds;

  @override
  State<DreamPolicyDrawer> createState() => _DreamPolicyDrawerState();
}

class _DreamPolicyDrawerState extends State<DreamPolicyDrawer> {
  late bool _enabled;
  late TextEditingController _timeCtrl;
  late TextEditingController _minIncrCtrl;
  late bool _idleOnly;
  late double _grayZoneMin;
  late double _autoMergeMin;
  late TextEditingController _maxClustersCtrl;
  late TextEditingController _budgetCtrl;
  late TextEditingController _retentionCtrl;
  late String _model;
  late Set<String> _scopes;
  bool _saving = false;
  String? _error;

  @override
  void initState() {
    super.initState();
    final c = widget.config;
    _enabled = c.enabled;
    _timeCtrl = TextEditingController(text: c.cron);
    _minIncrCtrl = TextEditingController(text: '${c.minIncrementalTrigger}');
    _idleOnly = c.idleOnly;
    _grayZoneMin = c.grayZoneMin.clamp(0.25, 0.85);
    _autoMergeMin = c.autoMergeMin.clamp(0.70, 0.98);
    if (_autoMergeMin - _grayZoneMin < 0.05) {
      _autoMergeMin = (_grayZoneMin + 0.05).clamp(0.70, 0.98);
    }
    _maxClustersCtrl = TextEditingController(text: '${c.maxCandidatesPerRun}');
    _budgetCtrl = TextEditingController(text: '${c.dailyTokenBudget}');
    _retentionCtrl = TextEditingController(text: '${c.retentionDays}');
    _model = c.model;
    _scopes = Set<String>.from(c.scopes);
  }

  @override
  void dispose() {
    _timeCtrl.dispose();
    _minIncrCtrl.dispose();
    _maxClustersCtrl.dispose();
    _budgetCtrl.dispose();
    _retentionCtrl.dispose();
    super.dispose();
  }

  void _restoreDefaults() {
    setState(() {
      _enabled = true;
      _timeCtrl.text = '03:00';
      _minIncrCtrl.text = '8';
      _idleOnly = true;
      _grayZoneMin = 0.78;
      _autoMergeMin = 0.90;
      _maxClustersCtrl.text = '12';
      _budgetCtrl.text = '50000';
      _retentionCtrl.text = '30';
      _model = '';
      _scopes = _kAllScopes.map((e) => e.id).toSet();
      _error = null;
    });
    widget.onPreviewThresholds(_grayZoneMin, _autoMergeMin);
  }

  Future<void> _save() async {
    final cron = _timeCtrl.text.trim();
    if (!RegExp(r'^\d{2}:\d{2}$').hasMatch(cron)) {
      setState(() => _error = '每日定时格式须为 HH:MM（例如 03:00）');
      return;
    }
    if (_scopes.isEmpty) {
      setState(() => _error = '请至少勾选一个参与整理的作用域');
      return;
    }
    final parsedBudget = int.tryParse(_budgetCtrl.text.trim()) ?? 50000;
    final parsedRetention = int.tryParse(_retentionCtrl.text.trim()) ?? 30;
    if (_autoMergeMin - _grayZoneMin < 0.05) {
      setState(() => _error = '自动合并阈值须至少比灰区复核下限高 0.05');
      return;
    }
    if (parsedRetention < 7 || parsedRetention > 90) {
      setState(() => _error = '快照保留天数须在 7~90 之间');
      return;
    }
    if (parsedBudget < 10000 || parsedBudget > 2000000) {
      setState(() => _error = '每日 Token 预算须在 10,000~2,000,000 之间');
      return;
    }
    setState(() {
      _saving = true;
      _error = null;
    });
    try {
      await widget.client.updateDreamConfig(
        enabled: _enabled,
        cron: cron,
        minIncrementalTrigger: int.tryParse(_minIncrCtrl.text.trim()) ?? 8,
        idleOnly: _idleOnly,
        grayZoneMin: _grayZoneMin,
        similarityThreshold: _autoMergeMin,
        maxCandidatesPerRun: int.tryParse(_maxClustersCtrl.text.trim()) ?? 12,
        model: _model,
        dailyTokenBudget: parsedBudget,
        retentionDays: parsedRetention,
        scopes: _scopes.toList(growable: false),
      );
      if (!mounted) return;
      setState(() => _saving = false);
      widget.onSaved();
    } catch (err) {
      if (!mounted) return;
      setState(() {
        _saving = false;
        _error = '保存设置失败：$err';
      });
    }
  }

  @override
  Widget build(BuildContext context) {
    final tokens = RcodexDesktopTokens.of(context);
    final danger = tokens.semantic(DesktopTone.danger);
    final warning = tokens.semantic(DesktopTone.warning);

    return Align(
      alignment: Alignment.centerRight,
      child: Container(
        width: 460,
        height: double.infinity,
        decoration: BoxDecoration(
          color: tokens.card,
          border: Border(left: BorderSide(color: tokens.border)),
          boxShadow: [
            BoxShadow(
              color: Colors.black.withValues(alpha: 0.14),
              blurRadius: 24,
              offset: const Offset(-6, 0),
            ),
          ],
        ),
        child: Column(
          crossAxisAlignment: CrossAxisAlignment.stretch,
          children: [
            Container(
              padding: const EdgeInsets.fromLTRB(20, 16, 12, 14),
              decoration: BoxDecoration(
                border: Border(bottom: BorderSide(color: tokens.drawerHairline)),
              ),
              child: Row(
                children: [
                  Expanded(
                    child: Column(
                      crossAxisAlignment: CrossAxisAlignment.start,
                      children: [
                        Text(
                          '整理设置',
                          style: DesktopType.title.copyWith(
                            fontSize: 15,
                            fontWeight: FontWeight.w600,
                          ),
                        ),
                        const SizedBox(height: 2),
                        Text(
                          '调整相似度阈值时，左侧直方图会实时预览标尺位置。',
                          style: DesktopType.caption.copyWith(
                            fontSize: 11.5,
                            color: tokens.textMuted,
                          ),
                        ),
                      ],
                    ),
                  ),
                  IconButton(
                    padding: EdgeInsets.zero,
                    constraints: const BoxConstraints(
                      minWidth: 28,
                      minHeight: 28,
                    ),
                    onPressed: widget.onClose,
                    icon: DesktopIcon(
                      DesktopGlyph.close,
                      size: 14,
                      color: tokens.textMuted,
                    ),
                  ),
                ],
              ),
            ),
            Expanded(
              child: SingleChildScrollView(
                padding: const EdgeInsets.all(20),
                child: Column(
                  crossAxisAlignment: CrossAxisAlignment.stretch,
                  children: [
                    _GroupLabel('1. 调度触发'),
                    const SizedBox(height: 8),
                    _SwitchRow(
                      title: '启用自动整理',
                      subtitle: '每日定时低峰期自动扫描并归并重复记忆',
                      value: _enabled,
                      onChanged: (v) => setState(() => _enabled = v),
                    ),
                    const SizedBox(height: 10),
                    Row(
                      children: [
                        Expanded(
                          child: DesktopFormField(
                            label: '每日执行时间',
                            child: DesktopTextInput(
                              controller: _timeCtrl,
                              hintText: '03:00',
                            ),
                          ),
                        ),
                        const SizedBox(width: 12),
                        Expanded(
                          child: DesktopFormField(
                            label: '增量触发条数',
                            child: DesktopTextInput(
                              controller: _minIncrCtrl,
                              hintText: '8',
                            ),
                          ),
                        ),
                      ],
                    ),
                    const SizedBox(height: 10),
                    _SwitchRow(
                      title: '仅空闲时触发',
                      subtitle: '避免在活跃对话期间抢占模型调用预算',
                      value: _idleOnly,
                      onChanged: (v) => setState(() => _idleOnly = v),
                    ),
                    const SizedBox(height: 18),
                    _GroupLabel('2. 相似度双阈值'),
                    const SizedBox(height: 8),
                    _SliderRow(
                      label: '灰区复核下限 (0.25-0.85)',
                      value: _grayZoneMin,
                      min: 0.25,
                      max: (_autoMergeMin - 0.05).clamp(0.25, 0.85),
                      activeColor: warning.base,
                      onChanged: (v) {
                        setState(() => _grayZoneMin = v);
                        widget.onPreviewThresholds(_grayZoneMin, _autoMergeMin);
                      },
                    ),
                    const SizedBox(height: 8),
                    _SliderRow(
                      label: '自动合并阈值 (0.70-0.98)',
                      value: _autoMergeMin,
                      min: (_grayZoneMin + 0.05).clamp(0.70, 0.98),
                      max: 0.98,
                      activeColor: tokens.primary,
                      onChanged: (v) {
                        setState(() => _autoMergeMin = v);
                        widget.onPreviewThresholds(_grayZoneMin, _autoMergeMin);
                      },
                    ),
                    const SizedBox(height: 18),
                    _GroupLabel('3. 规模与预算'),
                    const SizedBox(height: 8),
                    Row(
                      children: [
                        Expanded(
                          child: DesktopFormField(
                            label: '单批最大簇数 (1-32)',
                            child: DesktopTextInput(
                              controller: _maxClustersCtrl,
                            ),
                          ),
                        ),
                        const SizedBox(width: 12),
                        Expanded(
                          child: DesktopFormField(
                            label: '快照保留天数 (7-90)',
                            child: DesktopTextInput(controller: _retentionCtrl),
                          ),
                        ),
                      ],
                    ),
                    const SizedBox(height: 10),
                    DesktopFormField(
                      label: '每日 Token 预算上限 (10,000-2,000,000)',
                      child: DesktopTextInput(controller: _budgetCtrl),
                    ),
                    if (widget.availableModels.isNotEmpty) ...[
                      const SizedBox(height: 10),
                      DesktopFormField(
                        label: '所用模型',
                        child: PopupMenuButton<String>(
                          onSelected: (v) => setState(() => _model = v),
                          itemBuilder: (_) => [
                            const PopupMenuItem<String>(
                              value: '',
                              height: 32,
                              child: Text('跟随系统默认', style: DesktopType.caption),
                            ),
                            for (final m in widget.availableModels)
                              PopupMenuItem<String>(
                                value: m,
                                height: 32,
                                child: Text(m, style: DesktopType.code),
                              ),
                          ],
                          child: Container(
                            height: 36,
                            padding: const EdgeInsets.symmetric(horizontal: 10),
                            decoration: BoxDecoration(
                              color: tokens.canvas,
                              borderRadius: BorderRadius.circular(
                                DesktopRadius.md,
                              ),
                            ),
                            child: Row(
                              children: [
                                Expanded(
                                  child: Text(
                                    _model.isEmpty ? '跟随系统默认' : _model,
                                    maxLines: 1,
                                    overflow: TextOverflow.ellipsis,
                                    style: DesktopType.caption,
                                  ),
                                ),
                                DesktopIcon(
                                  DesktopGlyph.chevronDown,
                                  size: 13,
                                  color: tokens.textMuted,
                                ),
                              ],
                            ),
                          ),
                        ),
                      ),
                    ],
                    const SizedBox(height: 18),
                    _GroupLabel('4. 参与整理的作用域'),
                    const SizedBox(height: 8),
                    Wrap(
                      spacing: 6,
                      runSpacing: 6,
                      children: [
                        for (final s in _kAllScopes)
                          InkWell(
                            onTap: () => setState(() {
                              if (_scopes.contains(s.id)) {
                                _scopes.remove(s.id);
                              } else {
                                _scopes.add(s.id);
                              }
                            }),
                            borderRadius: BorderRadius.circular(
                              DesktopRadius.md,
                            ),
                            child: Container(
                              padding: const EdgeInsets.symmetric(
                                horizontal: 10,
                                vertical: 5,
                              ),
                              decoration: BoxDecoration(
                                color: _scopes.contains(s.id)
                                    ? tokens.primary.withValues(alpha: 0.12)
                                    : tokens.canvas,
                                borderRadius: BorderRadius.circular(
                                  DesktopRadius.md,
                                ),
                                border: Border.all(
                                  color: _scopes.contains(s.id)
                                      ? tokens.primary
                                      : tokens.border,
                                ),
                              ),
                              child: Text(
                                s.label,
                                style: DesktopType.caption.copyWith(
                                  color: _scopes.contains(s.id)
                                      ? tokens.primary
                                      : tokens.textPrimary,
                                ),
                              ),
                            ),
                          ),
                      ],
                    ),
                    const SizedBox(height: 12),
                    Container(
                      padding: const EdgeInsets.all(10),
                      decoration: BoxDecoration(
                        color: warning.soft.withValues(alpha: 0.5),
                        borderRadius: BorderRadius.circular(DesktopRadius.md),
                        border: Border.all(color: warning.border),
                      ),
                      child: Row(
                        children: [
                          DesktopIcon(
                            DesktopGlyph.pin,
                            size: 13,
                            color: warning.foreground,
                          ),
                          const SizedBox(width: 8),
                          Expanded(
                            child: Text(
                              '已置顶记忆受永久保护，任何自动整理批次都会跳过置顶条目。',
                              style: DesktopType.caption.copyWith(
                                fontSize: 11.5,
                                color: warning.foreground,
                              ),
                            ),
                          ),
                        ],
                      ),
                    ),
                    if (_error != null) ...[
                      const SizedBox(height: 12),
                      Text(
                        _error!,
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
              padding: const EdgeInsets.symmetric(horizontal: 20, vertical: 12),
              decoration: BoxDecoration(
                border: Border(top: BorderSide(color: tokens.drawerHairline)),
              ),
              child: Row(
                children: [
                  DesktopButton(
                    kind: DesktopButtonKind.ghost,
                    height: 30,
                    onPressed: _saving ? null : _restoreDefaults,
                    child: const Text('恢复默认'),
                  ),
                  const Spacer(),
                  DesktopButton(
                    kind: DesktopButtonKind.primary,
                    height: 30,
                    onPressed: _saving ? null : _save,
                    child: Text(_saving ? '保存中…' : '保存设置'),
                  ),
                ],
              ),
            ),
          ],
        ),
      ),
    );
  }
}

final class _GroupLabel extends StatelessWidget {
  const _GroupLabel(this.text);

  final String text;

  @override
  Widget build(BuildContext context) => Text(
    text,
    style: DesktopType.caption.copyWith(
      fontSize: 12,
      fontWeight: FontWeight.w600,
      color: RcodexDesktopTokens.of(context).textPrimary,
    ),
  );
}

final class _SwitchRow extends StatelessWidget {
  const _SwitchRow({
    required this.title,
    required this.subtitle,
    required this.value,
    required this.onChanged,
  });

  final String title;
  final String subtitle;
  final bool value;
  final ValueChanged<bool> onChanged;

  @override
  Widget build(BuildContext context) {
    final tokens = RcodexDesktopTokens.of(context);
    return Container(
      padding: const EdgeInsets.symmetric(horizontal: 12, vertical: 8),
      decoration: BoxDecoration(
        color: tokens.muted.withValues(alpha: 0.25),
        borderRadius: BorderRadius.circular(DesktopRadius.lg),
      ),
      child: Row(
        children: [
          Expanded(
            child: Column(
              crossAxisAlignment: CrossAxisAlignment.start,
              children: [
                Text(
                  title,
                  style: DesktopType.caption.copyWith(
                    fontWeight: FontWeight.w500,
                    color: tokens.textPrimary,
                  ),
                ),
                Text(
                  subtitle,
                  style: DesktopType.caption.copyWith(
                    fontSize: 11,
                    color: tokens.textMuted,
                  ),
                ),
              ],
            ),
          ),
          Switch(value: value, onChanged: onChanged),
        ],
      ),
    );
  }
}

final class _SliderRow extends StatelessWidget {
  const _SliderRow({
    required this.label,
    required this.value,
    required this.min,
    required this.max,
    required this.activeColor,
    required this.onChanged,
  });

  final String label;
  final double value;
  final double min;
  final double max;
  final Color activeColor;
  final ValueChanged<double> onChanged;

  @override
  Widget build(BuildContext context) {
    final tokens = RcodexDesktopTokens.of(context);
    return Column(
      crossAxisAlignment: CrossAxisAlignment.stretch,
      children: [
        Row(
          children: [
            Expanded(
              child: Text(
                label,
                style: DesktopType.caption.copyWith(color: tokens.textPrimary),
              ),
            ),
            Text(
              value.toStringAsFixed(2),
              style: DesktopType.code.copyWith(
                fontSize: 12,
                fontWeight: FontWeight.w600,
                color: activeColor,
              ),
            ),
          ],
        ),
        Slider(
          value: value.clamp(min, max),
          min: min,
          max: max,
          activeColor: activeColor,
          onChanged: onChanged,
        ),
      ],
    );
  }
}
