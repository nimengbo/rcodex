import 'dart:io';

import 'package:file_picker/file_picker.dart';
import 'package:flutter/foundation.dart';
import 'package:flutter/material.dart';
import 'package:flutter/services.dart';
import 'package:rcodex_protocol/models/taskbot.dart';
import 'package:rcodex_protocol/models/taskbot_worklog.dart';
import 'package:rcodex_protocol/services/gateway_api.dart';
import 'package:rcodex_ui_kit/rcodex_ui_kit.dart';

import '../gateway/desktop_data.dart';
import 'desktop_avatar_resolver.dart';
import 'desktop_model_picker.dart';
import 'desktop_taskbot_companion.dart';
import 'desktop_taskbot_tags.dart';
import 'desktop_view_parts.dart';
import 'taskbot_settings_api.dart';

part 'taskbot_settings_appearance.dart';
part 'taskbot_settings_webhook.dart';

class DesktopTaskBotSettings extends StatefulWidget {
  const DesktopTaskBotSettings({
    super.key,
    required this.data,
    required this.bot,
    this.api,
    this.recentWorkspaces = const [],
    this.tagPool = const [],
    required this.onUpdated,
    required this.onDeleted,
  });
  final DesktopData data;
  final TaskBotModel bot;
  final BotSettingsApi? api;
  final List<String> recentWorkspaces;
  final List<String> tagPool;
  final VoidCallback onUpdated;
  final VoidCallback onDeleted;

  @override
  State<DesktopTaskBotSettings> createState() => _SettingsState();
}

class _SettingsState extends State<DesktopTaskBotSettings> {
  late final api =
      widget.api ?? BotSettingsApi(widget.data.endpoint, widget.bot.id);
  final name = TextEditingController();
  final workspace = TextEditingController();
  final description = TextEditingController();
  final appearanceKey = GlobalKey();
  final appearanceController = ExpansibleController();
  late DesktopModelPickerValue model;
  late bool enabled;
  List<String> tags = const [];
  List<String> originalTags = const [];

  @override
  void didUpdateWidget(covariant DesktopTaskBotSettings oldWidget) {
    super.didUpdateWidget(oldWidget);
    if (!listEquals(widget.bot.tags, oldWidget.bot.tags)) {
      if (listEquals(tags, originalTags)) tags = widget.bot.tags;
      originalTags = widget.bot.tags;
    }
  }

  late String permission;
  BotSettings? current;
  bool busy = false;
  bool failed = false;

  @override
  void initState() {
    super.initState();
    load();
  }

  @override
  void dispose() {
    name.dispose();
    workspace.dispose();
    description.dispose();
    appearanceController.dispose();
    super.dispose();
  }

  Future<void> load() async {
    setState(() => failed = false);
    try {
      final value = await api.fetch();
      if (!mounted) return;
      setState(() {
        current = value;
        originalTags = value.bot.tags;
        reset();
      });
    } catch (_) {
      if (mounted) setState(() => failed = true);
    }
  }

  void reset() {
    final bot = current!.bot;
    name.text = bot.name;
    workspace.text = bot.workspacePath ?? '';
    description.text = bot.description;
    tags = originalTags;
    enabled = bot.enabled;
    permission = current!.permission;
    model = DesktopModelPickerValue(
      provider: bot.provider,
      providerConfigId: bot.providerConfigId,
      model: bot.model ?? '',
      reasoningEffort: bot.reasoningEffort,
    );
  }

  int get changes {
    final bot = current!.bot;
    return [
      name.text.trim() != bot.name.trim(),
      workspace.text.trim() != (bot.workspacePath ?? '').trim(),
      description.text.trim() != bot.description.trim(),
      !listEquals(tags, originalTags),
      enabled != bot.enabled,
      permission != current!.permission,
      model.provider != bot.provider ||
          model.providerConfigId != bot.providerConfigId ||
          model.model != (bot.model ?? '') ||
          model.reasoningEffort != bot.reasoningEffort,
    ].where((changed) => changed).length;
  }

  Future<void> run(Future<void> Function() action) async {
    if (busy || !mounted) return;
    setState(() => busy = true);
    try {
      await action();
    } catch (error) {
      if (mounted) {
        desktopToast(
          context,
          error is FormatException ? error.message : '操作失败：$error',
          tone: DesktopTone.danger,
        );
      }
    } finally {
      if (mounted) setState(() => busy = false);
    }
  }

  void accept(BotSettings result, {bool resetCore = false}) {
    if (!mounted) return;
    setState(() {
      current = result;
      if (resetCore) {
        originalTags = result.bot.tags;
        reset();
      }
    });
    widget.onUpdated();
  }

  Future<void> save() async {
    final result = await api.update({
      'name': name.text.trim(),
      'description': description.text.trim(),
      if (!listEquals(tags, originalTags)) 'tags': tags.isEmpty ? null : tags,
      'enabled': enabled,
      'workspacePath': workspace.text.trim().isEmpty
          ? null
          : workspace.text.trim(),
      'permissionMode': permission,
      'provider': model.provider,
      'providerConfigId': model.providerConfigId?.isEmpty == true
          ? null
          : model.providerConfigId,
      'model': model.model.isEmpty ? null : model.model,
      'reasoningEffort': model.reasoningEffort?.isEmpty == true
          ? null
          : model.reasoningEffort,
    });
    accept(result, resetCore: true);
    if (mounted) desktopToast(context, '配置已保存');
  }

  Future<bool> confirm(String title, String message, String label) =>
      desktopConfirm(context, title, message, label);

  Future<void> delete() async {
    if (!await desktopConfirm(
          context,
          '删除智能体',
          '确认删除「${current!.bot.name}」？此操作无法撤销。',
          '长按删除',
          holdToConfirm: true,
        ) ||
        !mounted) {
      return;
    }
    await run(() async {
      await api.delete();
      if (mounted) widget.onDeleted();
    });
  }

  Future<void> chooseWorkspace() async {
    final data = widget.data;
    final roots = data.api.fetchWorkspaceRoots(data.endpoint);
    final selected = await showDialog<String>(
      context: context,
      builder: (dialog) {
        Widget option(String path) => ListTile(
          title: Text(path),
          onTap: () => Navigator.pop(dialog, path),
        );
        return AlertDialog(
          title: const Text('选择项目目录'),
          content: SizedBox(
            width: 480,
            child: SingleChildScrollView(
              child: Column(
                mainAxisSize: MainAxisSize.min,
                crossAxisAlignment: CrossAxisAlignment.start,
                children: [
                  if (widget.recentWorkspaces.isNotEmpty) ...[
                    const Text('最近使用'),
                    ...widget.recentWorkspaces.map(option),
                    Divider(
                      height: 16,
                      color: RcodexDesktopTokens.of(context).drawerHairline,
                    ),
                  ],
                  const Text('已授权目录'),
                  FutureBuilder(
                    future: roots,
                    builder: (context, snapshot) {
                      if (snapshot.hasError) {
                        return const Text('读取授权目录失败，请手动输入路径');
                      }
                      if (!snapshot.hasData) {
                        return const LinearProgressIndicator();
                      }
                      final paths = snapshot.data!.roots;
                      if (paths.isEmpty) return const Text('暂无授权目录');
                      return Column(children: paths.map(option).toList());
                    },
                  ),
                ],
              ),
            ),
          ),
          actions: [
            TextButton(
              onPressed: () => Navigator.pop(dialog),
              child: const Text('取消'),
            ),
          ],
        );
      },
    );
    if (mounted && selected != null) setState(() => workspace.text = selected);
  }

  Widget field(
    TextEditingController controller,
    String label,
    String hint, {
    int lines = 1,
  }) => TextField(
    controller: controller,
    enabled: !busy,
    onChanged: (_) => setState(() {}),
    maxLines: lines,
    decoration: InputDecoration(
      labelText: label,
      hintText: hint,
      isDense: true,
    ),
  );

  void jumpToAppearance() {
    appearanceController.expand();
    WidgetsBinding.instance.addPostFrameCallback((_) {
      final target = appearanceKey.currentContext;
      if (target != null) {
        Scrollable.ensureVisible(
          target,
          duration: const Duration(milliseconds: 250),
        );
      }
    });
  }

  @override
  Widget build(BuildContext context) {
    final settings = current;
    if (settings == null) {
      return Center(
        child: failed
            ? TextButton(onPressed: load, child: const Text('配置加载失败，点击重试'))
            : const DesktopSpinner(),
      );
    }
    final count = changes;
    return Center(
      child: ConstrainedBox(
        constraints: const BoxConstraints(maxWidth: 820),
        child: Column(
          children: [
            if (busy) const LinearProgressIndicator(minHeight: 2),
            Expanded(
              child: SingleChildScrollView(
                padding: const EdgeInsets.all(16),
                child: Column(
                  spacing: 14,
                  crossAxisAlignment: CrossAxisAlignment.stretch,
                  children: [
                    DesktopCard(
                      padding: const EdgeInsets.all(16),
                      child: Row(
                        children: [
                          InkWell(
                            onTap: jumpToAppearance,
                            child: avatar(settings.bot.avatar),
                          ),
                          const SizedBox(width: 12),
                          Expanded(
                            child: Column(
                              crossAxisAlignment: CrossAxisAlignment.start,
                              children: [
                                Text(
                                  name.text.trim().isEmpty
                                      ? settings.bot.name
                                      : name.text.trim(),
                                  maxLines: 1,
                                  overflow: TextOverflow.ellipsis,
                                  style: DesktopType.title,
                                ),
                                Text(
                                  '${enabled ? '运行中' : '已暂停'} · ${model.model.isEmpty ? model.provider : model.model} · ${model.reasoningEffort ?? '默认强度'}',
                                  overflow: TextOverflow.ellipsis,
                                ),
                              ],
                            ),
                          ),
                          TextButton(
                            onPressed: jumpToAppearance,
                            child: const Text('更换头像'),
                          ),
                          Switch(
                            value: enabled,
                            onChanged: busy
                                ? null
                                : (value) => setState(() => enabled = value),
                          ),
                        ],
                      ),
                    ),
                    DesktopCard(
                      padding: const EdgeInsets.all(16),
                      child: Column(
                        spacing: 14,
                        crossAxisAlignment: CrossAxisAlignment.stretch,
                        children: [
                          const Text('核心配置', style: DesktopType.title),
                          const Text('模型与推理强度'),
                          DesktopModelPickerPopover(
                            triggerVariant:
                                DesktopModelPickerTriggerVariant.field,
                            inlineRuntimeControls: true,
                            data: widget.data,
                            value: model,
                            disabled: busy,
                            showServiceTier: false,
                            openUpward: false,
                            onChanged: (next) => setState(() => model = next),
                          ),
                          field(name, '名称', '输入智能体名称'),
                          Row(
                            children: [
                              Expanded(
                                child: field(
                                  workspace,
                                  '绑定项目目录（可选）',
                                  '留空为通用对话；可选授权项目目录',
                                ),
                              ),
                              IconButton(
                                tooltip: '选择项目目录',
                                onPressed: busy ? null : chooseWorkspace,
                                icon: const DesktopIcon(DesktopGlyph.folderOpen),
                              ),
                            ],
                          ),
                          field(
                            description,
                            '职责说明 · ${description.text.characters.length} 字',
                            '描述智能体的专长领域与协作边界',
                            lines: 3,
                          ),
                          AbsorbPointer(
                            absorbing: busy,
                            child: TaskBotTagEditor(
                              tags: tags,
                              pool: widget.tagPool,
                              onChanged: (next) => setState(() => tags = next),
                            ),
                          ),
                          const Text('操作审批策略', style: DesktopType.title),
                          Wrap(
                            spacing: 8,
                            runSpacing: 6,
                            children: [
                              for (final option in permissionLabels.entries)
                                ChoiceChip(
                                  label: Text(option.value),
                                  selected: permission == option.key,
                                  onSelected: busy
                                      ? null
                                      : (_) => setState(
                                          () => permission = option.key,
                                        ),
                                ),
                            ],
                          ),
                          Text(switch (permission) {
                            'ask' => '操作前向你确认，经同意后再执行。',
                            'full' => '最大程度自动执行工具与命令，减少中途打断。',
                            _ => '常规读写与排查自动放行，敏感凭据或高危操作暂停等待审批。',
                          }),
                        ],
                      ),
                    ),
                    _Appearance(key: appearanceKey, owner: this),
                    _Webhook(owner: this),
                    Align(
                      alignment: Alignment.centerLeft,
                      child: DesktopButton(
                        kind: DesktopButtonKind.danger,
                        onPressed: busy ? null : delete,
                        child: const Text('删除智能体'),
                      ),
                    ),
                  ],
                ),
              ),
            ),
            Padding(
              padding: const EdgeInsets.all(12),
              child: Row(
                children: [
                  Expanded(child: Text(count == 0 ? '所有配置已同步' : '$count 项未保存')),
                  if (count > 0)
                    TextButton(
                      onPressed: busy ? null : () => setState(reset),
                      child: const Text('重置'),
                    ),
                  DesktopButton(
                    kind: DesktopButtonKind.primary,
                    onPressed: busy || count == 0 || name.text.trim().isEmpty
                        ? null
                        : () => run(save),
                    child: const Text('保存配置'),
                  ),
                ],
              ),
            ),
          ],
        ),
      ),
    );
  }

  Widget avatar(
    TaskBotAvatarConfig config, {
    String? state,
    double size = 52,
  }) => DesktopBotAvatar(
    seed: widget.bot.id,
    customDimension: size,
    avatar: toDesktopAvatarConfig(
      config,
      widget.data.endpoint,
      stateKey: state,
    ),
    imageHeaders: buildDesktopAvatarHeaders(widget.data.endpoint),
  );
}
