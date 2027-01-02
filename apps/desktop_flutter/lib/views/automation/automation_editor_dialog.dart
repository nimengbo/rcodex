import 'dart:async';
import 'dart:math' as math;

import 'package:file_picker/file_picker.dart';
import 'package:flutter/material.dart';
import 'package:rcodex_protocol/models/automation.dart';
import 'package:rcodex_ui_kit/rcodex_ui_kit.dart';

import '../../gateway/desktop_data.dart';
import '../desktop_model_picker.dart';

/// 打开 1:1 三段式「新建 / 编辑定时任务」512px 弹窗。
Future<bool> showAutomationEditorDialog(
  BuildContext context, {
  required DesktopData data,
  required ScheduleOptionsFullModel options,
  required List<NotificationChannelModel> channels,
  required Future<void> Function(ScheduleMutationInput input) onSubmit,
  ScheduleItemModel? editing,
}) async {
  final saved = await showDialog<bool>(
    context: context,
    barrierDismissible: editing == null,
    builder: (ctx) => _AutomationEditorDialog(
      data: data,
      options: options,
      channels: channels,
      editing: editing,
      onSubmit: onSubmit,
    ),
  );
  return saved == true;
}

String _formatLocalInput(DateTime dt) {
  final local = dt.toLocal();
  String pad(int v) => v.toString().padLeft(2, '0');
  return '${local.year}-${pad(local.month)}-${pad(local.day)} ${pad(local.hour)}:${pad(local.minute)}';
}

DateTime? _parseLocalInput(String raw) {
  final normalized = raw.trim().replaceFirst(' ', 'T');
  return DateTime.tryParse(normalized);
}

final class _AutomationEditorDialog extends StatefulWidget {
  const _AutomationEditorDialog({
    required this.data,
    required this.options,
    required this.channels,
    required this.onSubmit,
    this.editing,
  });

  final DesktopData data;
  final ScheduleOptionsFullModel options;
  final List<NotificationChannelModel> channels;
  final Future<void> Function(ScheduleMutationInput input) onSubmit;
  final ScheduleItemModel? editing;

  @override
  State<_AutomationEditorDialog> createState() =>
      _AutomationEditorDialogState();
}

final class _AutomationEditorDialogState extends State<_AutomationEditorDialog> {
  late final TextEditingController _nameCtrl;
  late final TextEditingController _cronCtrl;
  late final TextEditingController _runAtCtrl;
  late final TextEditingController _intervalCtrl;
  late final TextEditingController _workspaceCtrl;
  late final TextEditingController _promptCtrl;

  late String _mode;
  late String _triggerType;
  late String _targetBotId;
  late String _targetGroupId;
  late String _deliveryMode;
  late List<String> _channelIds;
  late DesktopModelPickerValue _model;

  bool _saving = false;
  String? _errorText;

  bool get _isEdit => widget.editing != null;

  @override
  void initState() {
    super.initState();
    final edit = widget.editing;
    final bots = widget.options.taskbots;
    final groups = widget.options.botgroups;
    final firstBot =
        bots.where((b) => b.enabled).firstOrNull ?? bots.firstOrNull;
    final firstGroup =
        groups.where((g) => g.enabled).firstOrNull ?? groups.firstOrNull;

    _nameCtrl = TextEditingController(text: edit?.name ?? '');
    _cronCtrl = TextEditingController(
      text: (edit?.trigger?.expression?.trim() ?? '').isNotEmpty
          ? edit!.trigger!.expression!.trim()
          : '0 9 * * *',
    );
    final editRunAt = edit?.trigger?.runAt != null
        ? DateTime.tryParse(edit!.trigger!.runAt!)
        : null;
    _runAtCtrl = TextEditingController(
      text: _formatLocalInput(
        editRunAt ?? DateTime.now().add(const Duration(minutes: 30)),
      ),
    );
    final intervalSecs = edit?.trigger?.intervalSeconds;
    final intervalMins = intervalSecs != null
        ? math.max(5, (intervalSecs / 60).round())
        : 60;
    _intervalCtrl = TextEditingController(text: '$intervalMins');
    _workspaceCtrl = TextEditingController(text: edit?.workspacePath ?? '');
    _promptCtrl = TextEditingController(text: edit?.prompt ?? '');

    if (edit != null) {
      final m = edit.executionMode;
      _mode =
          (m == 'taskbot' || m == 'botgroup' || m == 'development')
          ? m!
          : 'assistant';
      final t = edit.trigger?.type;
      _triggerType = (t == 'once' || t == 'interval') ? t! : 'cron';
      _targetBotId = edit.targetBotId ?? firstBot?.id ?? '';
      _targetGroupId = edit.targetGroupId ?? firstGroup?.id ?? '';
      _deliveryMode = edit.deliveryMode == 'isolated'
          ? 'isolated'
          : 'source_session';
      _channelIds = List<String>.from(edit.notificationChannelIds);
      _model = DesktopModelPickerValue(
        provider: edit.provider ?? '',
        providerConfigId: edit.providerConfigId,
        model: edit.model ?? '',
      );
    } else {
      _mode = firstBot != null ? 'taskbot' : 'assistant';
      _triggerType = 'cron';
      _targetBotId = firstBot?.id ?? '';
      _targetGroupId = firstGroup?.id ?? '';
      _deliveryMode = 'source_session';
      _channelIds = <String>[];
      _model = const DesktopModelPickerValue(provider: '', model: '');
      unawaited(_prefillDefaultModel());
    }
  }

  Future<void> _prefillDefaultModel() async {
    try {
      final catalog = await DesktopModelCatalogCache.fetch(widget.data);
      if (!mounted || _isEdit || _model.model.isNotEmpty) return;
      final first =
          catalog.providers.where((p) => p.enabled).firstOrNull ??
          catalog.providers.firstOrNull;
      if (first == null) return;
      final defModel = first.defaultModel?.trim() ?? '';
      final modelId = defModel.isNotEmpty
          ? defModel
          : (first.models.firstOrNull?.id ?? '');
      setState(() {
        _model = DesktopModelPickerValue(
          provider: first.provider,
          providerConfigId: first.providerConfigId,
          model: modelId,
        );
      });
    } catch (_) {}
  }

  @override
  void dispose() {
    _nameCtrl.dispose();
    _cronCtrl.dispose();
    _runAtCtrl.dispose();
    _intervalCtrl.dispose();
    _workspaceCtrl.dispose();
    _promptCtrl.dispose();
    super.dispose();
  }

  Future<void> _pickWorkspace() async {
    final directory = await FilePicker.platform.getDirectoryPath();
    if (!mounted || directory == null || directory.trim().isEmpty) return;
    setState(() => _workspaceCtrl.text = directory.trim());
  }

  Future<void> _pickOnceDateTime() async {
    final initial =
        _parseLocalInput(_runAtCtrl.text) ??
        DateTime.now().add(const Duration(minutes: 30));
    final date = await showDatePicker(
      context: context,
      initialDate: initial,
      firstDate: DateTime.now().subtract(const Duration(days: 1)),
      lastDate: DateTime.now().add(const Duration(days: 365 * 2)),
    );
    if (date == null || !mounted) return;
    final time = await showTimePicker(
      context: context,
      initialTime: TimeOfDay.fromDateTime(initial),
    );
    if (time == null || !mounted) return;
    final combined = DateTime(
      date.year,
      date.month,
      date.day,
      time.hour,
      time.minute,
    );
    setState(() => _runAtCtrl.text = _formatLocalInput(combined));
  }

  Future<void> _submit() async {
    if (_saving) return;
    final name = _nameCtrl.text.trim();
    final prompt = _promptCtrl.text.trim();
    if (name.isEmpty) {
      setState(() => _errorText = '请输入任务名称');
      return;
    }
    if (prompt.isEmpty) {
      setState(() => _errorText = '请输入执行指令');
      return;
    }
    if (_mode == 'taskbot' && _targetBotId.isEmpty) {
      setState(() => _errorText = '请选择目标智能体');
      return;
    }
    if (_mode == 'botgroup' && _targetGroupId.isEmpty) {
      setState(() => _errorText = '请选择目标 BOT 群');
      return;
    }
    if (_mode == 'development' && _workspaceCtrl.text.trim().isEmpty) {
      setState(() => _errorText = '请填写或选择工作区目录');
      return;
    }

    String? runAtIso;
    if (_triggerType == 'once') {
      final parsed = _parseLocalInput(_runAtCtrl.text);
      if (parsed == null) {
        setState(() => _errorText = '请按 YYYY-MM-DD HH:mm 格式填写执行时间');
        return;
      }
      runAtIso = parsed.toUtc().toIso8601String();
    }

    int? intervalSecs;
    if (_triggerType == 'interval') {
      final mins = int.tryParse(_intervalCtrl.text.trim());
      if (mins == null || mins < 5 || mins > 10080) {
        setState(() => _errorText = '固定间隔需在 5 ~ 10080 分钟之间');
        return;
      }
      intervalSecs = mins * 60;
    }

    setState(() {
      _saving = true;
      _errorText = null;
    });

    try {
      final input = ScheduleMutationInput(
        name: name,
        prompt: prompt,
        triggerType: _triggerType,
        expression: _triggerType == 'cron' ? _cronCtrl.text.trim() : null,
        runAt: runAtIso,
        intervalSeconds: intervalSecs,
        executionMode: _mode,
        deliveryMode: _mode == 'taskbot' ? _deliveryMode : null,
        workspacePath: _mode == 'development'
            ? _workspaceCtrl.text.trim()
            : null,
        targetBotId: _mode == 'taskbot' ? _targetBotId : null,
        targetGroupId: _mode == 'botgroup' ? _targetGroupId : null,
        provider: (_mode != 'taskbot' && _mode != 'botgroup')
            ? _model.provider
            : null,
        providerConfigId: (_mode != 'taskbot' && _mode != 'botgroup')
            ? _model.providerConfigId
            : null,
        model: (_mode != 'taskbot' && _mode != 'botgroup')
            ? _model.model
            : null,
        notificationChannelIds: _channelIds,
      );
      await widget.onSubmit(input);
      if (mounted) Navigator.of(context).pop(true);
    } catch (err) {
      if (!mounted) return;
      setState(() {
        _saving = false;
        _errorText = '$err';
      });
    }
  }

  @override
  Widget build(BuildContext context) {
    final tokens = RcodexDesktopTokens.of(context);
    final danger = tokens.semantic(DesktopTone.danger);
    final screen = MediaQuery.sizeOf(context);
    final width = math.min(512.0, screen.width - 32);
    final maxHeight = screen.height * 0.88;
    final readyChannels = widget.channels
        .where((c) => c.selectableForSchedule)
        .toList(growable: false);
    final showModelPicker = _mode != 'taskbot' && _mode != 'botgroup';

    return PopScope(
      canPop: !_saving,
      child: Dialog(
        backgroundColor: tokens.popover,
        shape: RoundedRectangleBorder(
          borderRadius: BorderRadius.circular(DesktopRadius.xl),
        ),
        child: ConstrainedBox(
          constraints: BoxConstraints(
            maxWidth: width,
            minWidth: math.min(width, 360),
            maxHeight: maxHeight,
          ),
          child: ClipRRect(
            borderRadius: BorderRadius.circular(DesktopRadius.xl),
            child: Column(
              mainAxisSize: MainAxisSize.min,
              crossAxisAlignment: CrossAxisAlignment.stretch,
              children: [
                // 固定顶栏
                Container(
                  padding: const EdgeInsets.fromLTRB(20, 18, 12, 14),
                  decoration: BoxDecoration(
                    border: Border(
                      bottom: BorderSide(color: tokens.drawerHairline),
                    ),
                  ),
                  child: Row(
                    crossAxisAlignment: CrossAxisAlignment.start,
                    children: [
                      Expanded(
                        child: Column(
                          crossAxisAlignment: CrossAxisAlignment.start,
                          children: [
                            Text(
                              _isEdit ? '编辑定时任务' : '新建定时任务',
                              style: DesktopType.title.copyWith(fontSize: 16),
                            ),
                            const SizedBox(height: 3),
                            Text(
                              '按 Cron 周期自动触发助手执行并汇总结果。',
                              style: DesktopType.caption.copyWith(
                                fontSize: 12,
                                color: tokens.textMuted,
                              ),
                            ),
                          ],
                        ),
                      ),
                      if (!_saving)
                        DesktopButton(
                          tooltip: '关闭',
                          height: 28,
                          padding: const EdgeInsets.symmetric(horizontal: 6),
                          onPressed: () => Navigator.of(context).pop(false),
                          child: const DesktopIcon(
                            DesktopGlyph.close,
                            size: 15,
                          ),
                        ),
                    ],
                  ),
                ),

                // 滚动主体
                Flexible(
                  child: SingleChildScrollView(
                    padding: const EdgeInsets.fromLTRB(20, 14, 20, 16),
                    child: Column(
                      crossAxisAlignment: CrossAxisAlignment.stretch,
                      children: [
                        if (_errorText != null) ...[
                          Container(
                            margin: const EdgeInsets.only(bottom: 12),
                            padding: const EdgeInsets.symmetric(
                              horizontal: 12,
                              vertical: 10,
                            ),
                            decoration: BoxDecoration(
                              color: danger.soft,
                              borderRadius: BorderRadius.circular(
                                DesktopRadius.md,
                              ),
                              border: Border.all(color: danger.border),
                            ),
                            child: Text(
                              _errorText!,
                              style: DesktopType.caption.copyWith(
                                color: danger.foreground,
                              ),
                            ),
                          ),
                        ],
                        DesktopFormField(
                          label: '任务名称',
                          required: true,
                          child: DesktopTextInput(
                            controller: _nameCtrl,
                            enabled: !_saving,
                            hintText: '例如：每日构建与依赖巡检',
                          ),
                        ),
                        const SizedBox(height: 12),

                        DesktopFormField(
                          label: '执行对象',
                          child: Align(
                            alignment: Alignment.centerLeft,
                            child: DesktopSegmentedControl<String>(
                              value: _mode,
                              height: 30,
                              onChanged: (next) {
                                if (!_saving) setState(() => _mode = next);
                              },
                              options: const [
                                (value: 'taskbot', label: '智能体', icon: null),
                                (value: 'botgroup', label: 'BOT 群', icon: null),
                                (value: 'assistant', label: '日常助手', icon: null),
                                (
                                  value: 'development',
                                  label: '研发会话',
                                  icon: null,
                                ),
                              ],
                            ),
                          ),
                        ),
                        const SizedBox(height: 12),

                        if (_mode == 'taskbot') ...[
                          LayoutBuilder(
                            builder: (context, c) {
                              final stack = c.maxWidth < 400;
                              final botField = DesktopFormField(
                                label: '目标智能体',
                                required: true,
                                child: _PopoverSelect<String>(
                                  value: _targetBotId,
                                  placeholder: '请选择智能体',
                                  disabled: _saving,
                                  items: [
                                    for (final b in widget.options.taskbots)
                                      (
                                        value: b.id,
                                        label: b.enabled
                                            ? b.name
                                            : '${b.name}（已停用）',
                                        enabled: b.enabled,
                                      ),
                                  ],
                                  onChanged: (next) =>
                                      setState(() => _targetBotId = next),
                                ),
                              );
                              final deliveryField = DesktopFormField(
                                label: '结果投递',
                                child: DesktopSegmentedControl<String>(
                                  value: _deliveryMode,
                                  height: 32,
                                  expand: true,
                                  onChanged: (next) {
                                    if (!_saving) {
                                      setState(() => _deliveryMode = next);
                                    }
                                  },
                                  options: const [
                                    (
                                      value: 'source_session',
                                      label: '写入智能体对话',
                                      icon: null,
                                    ),
                                    (
                                      value: 'isolated',
                                      label: '仅记历史',
                                      icon: null,
                                    ),
                                  ],
                                ),
                              );
                              if (stack) {
                                return Column(
                                  crossAxisAlignment: CrossAxisAlignment.stretch,
                                  children: [
                                    botField,
                                    const SizedBox(height: 12),
                                    deliveryField,
                                  ],
                                );
                              }
                              return Row(
                                crossAxisAlignment: CrossAxisAlignment.start,
                                children: [
                                  Expanded(child: botField),
                                  const SizedBox(width: 12),
                                  Expanded(child: deliveryField),
                                ],
                              );
                            },
                          ),
                          const SizedBox(height: 12),
                        ],

                        if (_mode == 'botgroup') ...[
                          DesktopFormField(
                            label: '目标 BOT 群',
                            required: true,
                            child: _PopoverSelect<String>(
                              value: _targetGroupId,
                              placeholder: '请选择 BOT 群',
                              disabled: _saving,
                              items: [
                                for (final g in widget.options.botgroups)
                                  (
                                    value: g.id,
                                    label:
                                        '${g.name}（${g.memberCount} 成员）${!g.enabled ? ' · 已停用' : ''}',
                                    enabled: g.enabled,
                                  ),
                              ],
                              onChanged: (next) =>
                                  setState(() => _targetGroupId = next),
                            ),
                          ),
                          const SizedBox(height: 12),
                        ],

                        DesktopFormField(
                          label: '触发方式',
                          child: Align(
                            alignment: Alignment.centerLeft,
                            child: DesktopSegmentedControl<String>(
                              value: _triggerType,
                              height: 30,
                              onChanged: (next) {
                                if (!_saving) {
                                  setState(() => _triggerType = next);
                                }
                              },
                              options: const [
                                (value: 'cron', label: 'Cron 周期', icon: null),
                                (value: 'once', label: '一次性时间', icon: null),
                                (
                                  value: 'interval',
                                  label: '固定间隔',
                                  icon: null,
                                ),
                              ],
                            ),
                          ),
                        ),
                        const SizedBox(height: 12),

                        // 触发参数 + 执行模型（2 列并排）
                        LayoutBuilder(
                          builder: (context, c) {
                            final triggerField = switch (_triggerType) {
                              'once' => DesktopFormField(
                                label: '计划执行时间',
                                required: true,
                                child: DesktopTextInput(
                                  controller: _runAtCtrl,
                                  enabled: !_saving,
                                  hintText: 'YYYY-MM-DD HH:mm',
                                  style: DesktopType.code.copyWith(fontSize: 13),
                                  suffixIcon: DesktopButton(
                                    tooltip: '选择日期与时间',
                                    height: 24,
                                    padding: const EdgeInsets.symmetric(
                                      horizontal: 4,
                                    ),
                                    onPressed: _saving
                                        ? null
                                        : _pickOnceDateTime,
                                    child: DesktopIcon(
                                      DesktopGlyph.calendarClock,
                                      size: 13,
                                      color: tokens.textMuted,
                                    ),
                                  ),
                                ),
                              ),
                              'interval' => DesktopFormField(
                                label: '间隔分钟数（≥ 5）',
                                required: true,
                                child: DesktopTextInput(
                                  controller: _intervalCtrl,
                                  enabled: !_saving,
                                  hintText: '60',
                                  style: DesktopType.code.copyWith(fontSize: 13),
                                ),
                              ),
                              _ => Column(
                                crossAxisAlignment: CrossAxisAlignment.start,
                                children: [
                                  DesktopFormField(
                                    label: 'Cron 表达式（Asia/Shanghai）',
                                    required: true,
                                    child: DesktopTextInput(
                                      controller: _cronCtrl,
                                      enabled: !_saving,
                                      hintText: '0 9 * * *',
                                      style: DesktopType.code.copyWith(
                                        fontSize: 13,
                                      ),
                                    ),
                                  ),
                                  const SizedBox(height: 4),
                                  Text(
                                    '例如 0 9 * * * 表示每天 09:00。',
                                    style: DesktopType.micro.copyWith(
                                      fontSize: 11,
                                      color: tokens.textMuted,
                                    ),
                                  ),
                                ],
                              ),
                            };

                            if (!showModelPicker) return triggerField;

                            final modelField = DesktopFormField(
                              label: '执行模型',
                              child: Container(
                                height: 32,
                                alignment: Alignment.centerLeft,
                                padding: const EdgeInsets.symmetric(
                                  horizontal: 2,
                                ),
                                decoration: BoxDecoration(
                                  color: tokens.card,
                                  borderRadius: BorderRadius.circular(
                                    DesktopRadius.md,
                                  ),
                                ),
                                child: DesktopModelPickerPopover(
                                  data: widget.data,
                                  value: _model,
                                  disabled: _saving,
                                  showRuntimeControls: false,
                                  showServiceTier: false,
                                  openUpward: false,
                                  onChanged: (val) =>
                                      setState(() => _model = val),
                                ),
                              ),
                            );

                            if (c.maxWidth < 400) {
                              return Column(
                                crossAxisAlignment: CrossAxisAlignment.stretch,
                                children: [
                                  triggerField,
                                  const SizedBox(height: 12),
                                  modelField,
                                ],
                              );
                            }
                            return Row(
                              crossAxisAlignment: CrossAxisAlignment.start,
                              children: [
                                Expanded(child: triggerField),
                                const SizedBox(width: 12),
                                Expanded(child: modelField),
                              ],
                            );
                          },
                        ),

                        if (_mode == 'development') ...[
                          const SizedBox(height: 12),
                          DesktopFormField(
                            label: '工作区目录',
                            required: true,
                            child: Row(
                              children: [
                                Expanded(
                                  child: DesktopTextInput(
                                    controller: _workspaceCtrl,
                                    enabled: !_saving,
                                    hintText: '选择需要巡检或研发的项目目录',
                                    style: DesktopType.code.copyWith(
                                      fontSize: 12.5,
                                    ),
                                  ),
                                ),
                                const SizedBox(width: 8),
                                DesktopButton(
                                  kind: DesktopButtonKind.secondary,
                                  height: 32,
                                  padding: const EdgeInsets.symmetric(
                                    horizontal: 10,
                                  ),
                                  onPressed: _saving ? null : _pickWorkspace,
                                  child: const Text('浏览'),
                                ),
                              ],
                            ),
                          ),
                        ],

                        if (readyChannels.isNotEmpty) ...[
                          const SizedBox(height: 12),
                          DesktopFormField(
                            label: '通知渠道（可选）',
                            child: Wrap(
                              spacing: 6,
                              runSpacing: 6,
                              children: [
                                for (final ch in readyChannels)
                                  _ChannelMultiChip(
                                    label: ch.name,
                                    selected: _channelIds.contains(ch.id),
                                    disabled: _saving,
                                    onTap: () {
                                      setState(() {
                                        if (_channelIds.contains(ch.id)) {
                                          _channelIds = _channelIds
                                              .where((id) => id != ch.id)
                                              .toList(growable: false);
                                        } else {
                                          _channelIds = [..._channelIds, ch.id];
                                        }
                                      });
                                    },
                                  ),
                              ],
                            ),
                          ),
                        ],

                        const SizedBox(height: 12),
                        DesktopFormField(
                          label: '执行指令',
                          required: true,
                          child: DesktopTextInput(
                            controller: _promptCtrl,
                            enabled: !_saving,
                            minLines: 4,
                            maxLines: 6,
                            hintText: '写清需要助手检查的内容与输出格式',
                          ),
                        ),
                      ],
                    ),
                  ),
                ),

                // 吸底 Footer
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
                        padding: const EdgeInsets.symmetric(horizontal: 14),
                        onPressed: _saving
                            ? null
                            : () => Navigator.of(context).pop(false),
                        child: const Text('取消'),
                      ),
                      const SizedBox(width: 8),
                      DesktopButton(
                        kind: DesktopButtonKind.primary,
                        height: 30,
                        padding: const EdgeInsets.symmetric(horizontal: 14),
                        onPressed: _saving ? null : _submit,
                        child: Row(
                          mainAxisSize: MainAxisSize.min,
                          children: [
                            if (_saving) ...[
                              DesktopSpinner(size: 12, color: tokens.onPrimary),
                              const SizedBox(width: 6),
                            ],
                            Text(_isEdit ? '保存更改' : '创建任务'),
                          ],
                        ),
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

final class _ChannelMultiChip extends StatelessWidget {
  const _ChannelMultiChip({
    required this.label,
    required this.selected,
    required this.disabled,
    required this.onTap,
  });

  final String label;
  final bool selected;
  final bool disabled;
  final VoidCallback onTap;

  @override
  Widget build(BuildContext context) {
    final tokens = RcodexDesktopTokens.of(context);
    return MouseRegion(
      cursor: disabled ? SystemMouseCursors.basic : SystemMouseCursors.click,
      child: GestureDetector(
        onTap: disabled ? null : onTap,
        child: Container(
          height: 26,
          padding: const EdgeInsets.symmetric(horizontal: 10),
          decoration: BoxDecoration(
            color: selected ? tokens.secondary : tokens.card,
            borderRadius: BorderRadius.circular(DesktopRadius.md),
            border: Border.all(
              color: selected ? tokens.borderStrong : tokens.border,
            ),
          ),
          child: Row(
            mainAxisSize: MainAxisSize.min,
            children: [
              if (selected) ...[
                DesktopIcon(
                  DesktopGlyph.check,
                  size: 12,
                  color: tokens.textPrimary,
                ),
                const SizedBox(width: 4),
              ],
              Text(
                label,
                style: DesktopType.caption.copyWith(
                  fontSize: 12,
                  fontWeight: selected ? FontWeight.w500 : FontWeight.w400,
                  color: selected ? tokens.textPrimary : tokens.textSecondary,
                ),
              ),
            ],
          ),
        ),
      ),
    );
  }
}

final class _PopoverSelect<T> extends StatelessWidget {
  const _PopoverSelect({
    required this.value,
    required this.placeholder,
    required this.items,
    required this.onChanged,
    this.disabled = false,
  });

  final T? value;
  final String placeholder;
  final List<({T value, String label, bool enabled})> items;
  final ValueChanged<T> onChanged;
  final bool disabled;

  @override
  Widget build(BuildContext context) {
    final tokens = RcodexDesktopTokens.of(context);
    final selected = items.where((item) => item.value == value).firstOrNull;
    final label = selected?.label ?? placeholder;

    return DesktopPopover(
      width: 240,
      targetAnchor: Alignment.bottomLeft,
      followerAnchor: Alignment.topLeft,
      offset: const Offset(0, 4),
      contentBuilder: (popoverCtx, close) => ConstrainedBox(
        constraints: const BoxConstraints(maxHeight: 240),
        child: ListView(
          shrinkWrap: true,
          padding: const EdgeInsets.all(6),
          children: [
            if (items.isEmpty)
              Padding(
                padding: const EdgeInsets.all(10),
                child: Text(
                  '暂无可选项',
                  style: DesktopType.caption.copyWith(color: tokens.textMuted),
                ),
              )
            else
              for (final item in items)
                InkWell(
                  borderRadius: BorderRadius.circular(DesktopRadius.md),
                  onTap: item.enabled
                      ? () {
                          close();
                          onChanged(item.value);
                        }
                      : null,
                  child: Container(
                    padding: const EdgeInsets.symmetric(
                      horizontal: 8,
                      vertical: 7,
                    ),
                    decoration: BoxDecoration(
                      color: item.value == value
                          ? tokens.muted
                          : Colors.transparent,
                      borderRadius: BorderRadius.circular(DesktopRadius.md),
                    ),
                    child: Row(
                      children: [
                        SizedBox(
                          width: 16,
                          child: item.value == value
                              ? DesktopIcon(
                                  DesktopGlyph.check,
                                  size: 13,
                                  color: tokens.textPrimary,
                                )
                              : null,
                        ),
                        const SizedBox(width: 6),
                        Expanded(
                          child: Text(
                            item.label,
                            maxLines: 1,
                            overflow: TextOverflow.ellipsis,
                            style: DesktopType.caption.copyWith(
                              fontSize: 12.5,
                              color: item.enabled
                                  ? tokens.textPrimary
                                  : tokens.textMuted.withValues(alpha: 0.5),
                            ),
                          ),
                        ),
                      ],
                    ),
                  ),
                ),
          ],
        ),
      ),
      triggerBuilder: (ctx, toggle, open) => MouseRegion(
        cursor: disabled ? SystemMouseCursors.basic : SystemMouseCursors.click,
        child: GestureDetector(
          behavior: HitTestBehavior.opaque,
          onTap: disabled ? null : toggle,
          child: Container(
            height: 32,
            padding: const EdgeInsets.symmetric(horizontal: 10),
            decoration: BoxDecoration(
              color: tokens.card,
              borderRadius: BorderRadius.circular(DesktopRadius.md),
              border: Border.all(
                color: open ? tokens.borderStrong : tokens.border,
              ),
            ),
            child: Row(
              children: [
                Expanded(
                  child: Text(
                    label,
                    maxLines: 1,
                    overflow: TextOverflow.ellipsis,
                    style: DesktopType.body.copyWith(
                      fontSize: 13,
                      color: selected != null
                          ? tokens.textPrimary
                          : tokens.textMuted,
                    ),
                  ),
                ),
                const SizedBox(width: 6),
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
    );
  }
}
