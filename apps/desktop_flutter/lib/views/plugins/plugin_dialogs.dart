/// 插件安装（3 Tab 512px）、动态设置（440px）、权限审计抽屉（440px）、Hook 日志弹窗（576px）与弹窗沙箱宿主。
library;

import 'dart:async';

import 'package:flutter/material.dart';
import 'package:flutter/services.dart';
import 'package:rcodex_protocol/models/user_plugin.dart';
import 'package:rcodex_ui_kit/rcodex_ui_kit.dart';

import '../../gateway/desktop_data.dart';
import '../desktop_media_preview.dart';
import '../desktop_view_parts.dart';
import 'plugin_helpers.dart';
import 'plugin_panel_sandbox.dart';

final RegExp _pluginIdPattern = RegExp(r'^[a-z0-9][a-z0-9._-]{1,47}$');

/// 1:1 复刻 Console `PluginAddDialog`（512px 弹窗，含 Git 仓库 / 本地导入 / 开发者模式 3 Tab）。
Future<bool> showPluginAddDialog(
  BuildContext context, {
  required DesktopData data,
  String initialTab = 'git',
  String pluginsDir = '',
}) async {
  final ok = await showDialog<bool>(
    context: context,
    builder: (ctx) => _PluginAddDialog(
      data: data,
      initialTab: initialTab,
      pluginsDir: pluginsDir,
    ),
  );
  return ok == true;
}

final class _PluginAddDialog extends StatefulWidget {
  const _PluginAddDialog({
    required this.data,
    required this.initialTab,
    required this.pluginsDir,
  });

  final DesktopData data;
  final String initialTab;
  final String pluginsDir;

  @override
  State<_PluginAddDialog> createState() => _PluginAddDialogState();
}

final class _PluginAddDialogState extends State<_PluginAddDialog> {
  late String _mode =
      const {'git', 'local', 'scaffold'}.contains(widget.initialTab)
      ? widget.initialTab
      : 'git';
  final _gitUrlController = TextEditingController();
  final _gitRefController = TextEditingController();
  final _idController = TextEditingController();
  final _nameController = TextEditingController();
  final _descController = TextEditingController();
  bool _idManuallyEdited = false;
  bool _gitAdvancedOpen = false;
  bool _capSkill = true;
  bool _capHook = true;
  bool _capMcp = false;
  bool _capFileViewer = false;
  bool _submitting = false;
  bool _copiedDir = false;
  bool _copiedPrompt = false;
  String? _createdDirPath;
  String _error = '';

  String get _effectivePluginsDir {
    final trimmed = widget.pluginsDir.trim();
    return trimmed.isEmpty ? '~/.rcodex/plugins' : trimmed;
  }

  @override
  void dispose() {
    _gitUrlController.dispose();
    _gitRefController.dispose();
    _idController.dispose();
    _nameController.dispose();
    _descController.dispose();
    super.dispose();
  }

  void _onNameChanged(String next) {
    if (_idManuallyEdited) return;
    final slug = next
        .trim()
        .toLowerCase()
        .replaceAll(RegExp(r'[^a-z0-9._-]+'), '-')
        .replaceAll(RegExp(r'^-+|-+$'), '');
    _idController.text = slug;
  }

  Future<void> _submitGit() async {
    final url = _gitUrlController.text.trim();
    if (url.isEmpty) {
      setState(() => _error = '请填写 Git 仓库地址');
      return;
    }
    setState(() {
      _submitting = true;
      _error = '';
    });
    try {
      await desktopSharedApi(widget.data).installGitPlugin(
        widget.data.endpoint,
        InstallGitPluginRequest(
          repoUrl: url,
          ref: _gitRefController.text.trim().isEmpty
              ? null
              : _gitRefController.text.trim(),
        ),
      );
      if (!mounted) return;
      desktopToast(context, '插件已从 Git 仓库安装');
      Navigator.of(context).pop(true);
    } catch (err) {
      if (mounted) {
        setState(() {
          _error = err.toString().replaceFirst('Exception: ', '');
          _submitting = false;
        });
      }
    }
  }

  Future<void> _scanLocal() async {
    setState(() {
      _submitting = true;
      _error = '';
    });
    try {
      final res = await desktopSharedApi(
        widget.data,
      ).rescanUserPlugins(widget.data.endpoint);
      if (!mounted) return;
      desktopToast(context, '已完成目录扫描，共发现 ${res.plugins.length} 个插件');
      Navigator.of(context).pop(true);
    } catch (err) {
      if (mounted) {
        setState(() {
          _error = err.toString().replaceFirst('Exception: ', '');
          _submitting = false;
        });
      }
    }
  }

  Future<void> _submitScaffold() async {
    final name = _nameController.text.trim();
    final id = _idController.text.trim();
    if (name.isEmpty) {
      setState(() => _error = '请输入插件名称');
      return;
    }
    if (!_pluginIdPattern.hasMatch(id)) {
      setState(() => _error = '标识支持 publisher.name 或 2~48 位小写字母、数字和连字符');
      return;
    }
    if (!_capSkill && !_capHook && !_capMcp && !_capFileViewer) {
      setState(() => _error = '请至少勾选一项示例能力');
      return;
    }
    setState(() {
      _submitting = true;
      _error = '';
    });
    try {
      final res = await desktopSharedApi(widget.data).scaffoldPlugin(
        widget.data.endpoint,
        ScaffoldPluginRequest(
          id: id,
          name: name,
          description: _descController.text.trim().isEmpty
              ? null
              : _descController.text.trim(),
          skill: _capSkill,
          hook: _capHook,
          mcp: _capMcp,
          fileViewer: _capFileViewer,
        ),
      );
      if (!mounted) return;
      final dir =
          res.pluginDir ??
          res.plugin?.dirPath ??
          '${_effectivePluginsDir.replaceAll(RegExp(r'/+$'), '')}/$id';
      setState(() {
        _createdDirPath = dir;
        _submitting = false;
      });
      desktopToast(context, '插件开发模板已生成');
    } catch (err) {
      if (mounted) {
        setState(() {
          _error = err.toString().replaceFirst('Exception: ', '');
          _submitting = false;
        });
      }
    }
  }

  Future<void> _copyPrompt() async {
    final id = _idController.text.trim();
    final name = _nameController.text.trim();
    final dir = _createdDirPath ?? _effectivePluginsDir;
    final caps = [
      if (_capSkill) 'Skill',
      if (_capHook) 'Hook',
      if (_capMcp) 'MCP',
      if (_capFileViewer) 'File Viewer',
    ].join(' / ');
    final prompt =
        '请帮我在 $dir 开发 rCodex 插件「$name」（插件标识：$id）。\n'
        '需要包含能力：$caps。\n'
        '清单文件为 rcodex-plugin.json，请声明最小必要 permissions 与 settingsSchema，并构建离线静态前端入口通过宿主机 API 通信。';
    await Clipboard.setData(ClipboardData(text: prompt));
    if (!mounted) return;
    setState(() => _copiedPrompt = true);
    desktopToast(context, '已复制 AI 开发规范提示词');
  }

  @override
  Widget build(BuildContext context) {
    final tokens = RcodexDesktopTokens.of(context);
    final danger = tokens.semantic(DesktopTone.danger);
    final gitUrlEmpty = _gitUrlController.text.trim().isEmpty;
    final scaffoldEmpty =
        _nameController.text.trim().isEmpty ||
        _idController.text.trim().isEmpty;
    final primaryDisabled =
        _submitting ||
        (_mode == 'git' && gitUrlEmpty) ||
        (_mode == 'scaffold' && scaffoldEmpty);

    return Dialog(
      backgroundColor: tokens.popover,
      shape: RoundedRectangleBorder(
        borderRadius: BorderRadius.circular(DesktopRadius.xl),
      ),
      child: ConstrainedBox(
        constraints: const BoxConstraints(maxWidth: 512, maxHeight: 660),
        child: ClipRRect(
          borderRadius: BorderRadius.circular(DesktopRadius.xl),
          child: Column(
            mainAxisSize: MainAxisSize.min,
            crossAxisAlignment: CrossAxisAlignment.stretch,
            children: [
              Padding(
                padding: const EdgeInsets.fromLTRB(20, 18, 20, 12),
                child: Column(
                  crossAxisAlignment: CrossAxisAlignment.stretch,
                  children: [
                    Row(
                      children: [
                        Expanded(child: Text('添加插件', style: DesktopType.title)),
                        DesktopIconAction(
                          DesktopGlyph.close,
                          '关闭',
                          _submitting
                              ? null
                              : () => Navigator.of(context).pop(),
                        ),
                      ],
                    ),
                    const SizedBox(height: 4),
                    Text(
                      '支持从 Git 仓库安装、导入本地插件目录，或生成开发模板进行自定义扩展。',
                      style: DesktopType.caption.copyWith(
                        color: tokens.textMuted,
                      ),
                    ),
                    const SizedBox(height: 12),
                    DesktopSegmentedControl<String>(
                      height: 32,
                      value: _mode,
                      expand: true,
                      onChanged: _submitting
                          ? (_) {}
                          : (v) => setState(() {
                              _mode = v;
                              _error = '';
                            }),
                      options: const [
                        (
                          value: 'git',
                          label: '从 Git 安装',
                          icon: DesktopIcon(DesktopGlyph.gitBranch, size: 13),
                        ),
                        (
                          value: 'local',
                          label: '本地导入',
                          icon: DesktopIcon(DesktopGlyph.folderOpen, size: 13),
                        ),
                        (
                          value: 'scaffold',
                          label: '开发者模式',
                          icon: DesktopIcon(DesktopGlyph.terminal, size: 13),
                        ),
                      ],
                    ),
                  ],
                ),
              ),
              Flexible(
                child: SingleChildScrollView(
                  padding: const EdgeInsets.fromLTRB(20, 4, 20, 16),
                  child: Column(
                    mainAxisSize: MainAxisSize.min,
                    crossAxisAlignment: CrossAxisAlignment.stretch,
                    children: [
                      if (_mode == 'git') ...[
                        DesktopFormField(
                          label: '仓库地址',
                          required: true,
                          child: DesktopTextInput(
                            controller: _gitUrlController,
                            enabled: !_submitting,
                            hintText:
                                'https://github.com/your-org/rcodex-plugin.git',
                            onChanged: (_) => setState(() {
                              if (_error.isNotEmpty) _error = '';
                            }),
                          ),
                        ),
                        const SizedBox(height: 6),
                        Text(
                          '支持 https://、ssh://、git@ 或局域网 http:// 地址，安装后需确认权限方可启用。',
                          style: DesktopType.caption.copyWith(
                            fontSize: 11.5,
                            color: tokens.textMuted,
                          ),
                        ),
                        const SizedBox(height: 12),
                        InkWell(
                          onTap: _submitting
                              ? null
                              : () => setState(
                                  () => _gitAdvancedOpen = !_gitAdvancedOpen,
                                ),
                          borderRadius: BorderRadius.circular(DesktopRadius.sm),
                          child: Padding(
                            padding: const EdgeInsets.symmetric(vertical: 4),
                            child: Row(
                              mainAxisSize: MainAxisSize.min,
                              children: [
                                Text(
                                  '高级选项',
                                  style: DesktopType.caption.copyWith(
                                    fontWeight: FontWeight.w500,
                                    color: tokens.textMuted,
                                  ),
                                ),
                                const SizedBox(width: 4),
                                DesktopIcon(
                                  _gitAdvancedOpen
                                      ? DesktopGlyph.chevronUp
                                      : DesktopGlyph.chevronDown,
                                  size: 13,
                                  color: tokens.textMuted,
                                ),
                              ],
                            ),
                          ),
                        ),
                        if (_gitAdvancedOpen) ...[
                          const SizedBox(height: 8),
                          DesktopFormField(
                            label: '分支或 Tag（可选）',
                            child: DesktopTextInput(
                              controller: _gitRefController,
                              enabled: !_submitting,
                              hintText: '留空跟随仓库默认分支',
                            ),
                          ),
                        ],
                      ] else if (_mode == 'local') ...[
                        Container(
                          padding: const EdgeInsets.all(14),
                          decoration: BoxDecoration(
                            color: tokens.muted.withValues(alpha: 0.35),
                            borderRadius: BorderRadius.circular(
                              DesktopRadius.lg,
                            ),
                          ),
                          child: Column(
                            crossAxisAlignment: CrossAxisAlignment.start,
                            children: [
                              const Text('宿主插件目录', style: DesktopType.ui),
                              const SizedBox(height: 8),
                              Container(
                                padding: const EdgeInsets.symmetric(
                                  horizontal: 10,
                                  vertical: 8,
                                ),
                                decoration: BoxDecoration(
                                  color: tokens.card,
                                  borderRadius: BorderRadius.circular(
                                    DesktopRadius.md,
                                  ),
                                  border: Border.all(
                                    color: tokens.drawerHairline,
                                  ),
                                ),
                                child: Row(
                                  children: [
                                    Expanded(
                                      child: SelectableText(
                                        _effectivePluginsDir,
                                        style: DesktopType.code.copyWith(
                                          fontSize: 11.5,
                                        ),
                                      ),
                                    ),
                                    const SizedBox(width: 8),
                                    DesktopButton(
                                      kind: DesktopButtonKind.ghost,
                                      height: 26,
                                      onPressed: () async {
                                        await Clipboard.setData(
                                          ClipboardData(
                                            text: _effectivePluginsDir,
                                          ),
                                        );
                                        if (!mounted) return;
                                        setState(() => _copiedDir = true);
                                        desktopToast(this.context, '已复制插件目录路径');
                                      },
                                      child: Text(_copiedDir ? '已复制' : '复制路径'),
                                    ),
                                  ],
                                ),
                              ),
                              const SizedBox(height: 8),
                              Text(
                                '将包含 rcodex-plugin.json 的插件文件夹放入上述目录后，点击下方扫描即可加载。',
                                style: DesktopType.caption.copyWith(
                                  color: tokens.textMuted,
                                ),
                              ),
                            ],
                          ),
                        ),
                      ] else if (_createdDirPath != null) ...[
                        Container(
                          padding: const EdgeInsets.all(12),
                          decoration: BoxDecoration(
                            color: tokens.semantic(DesktopTone.success).soft,
                            borderRadius: BorderRadius.circular(
                              DesktopRadius.lg,
                            ),
                            border: Border.all(
                              color: tokens
                                  .semantic(DesktopTone.success)
                                  .border,
                            ),
                          ),
                          child: Column(
                            crossAxisAlignment: CrossAxisAlignment.start,
                            children: [
                              const Text('插件脚手架已生成', style: DesktopType.ui),
                              const SizedBox(height: 6),
                              SelectableText(
                                _createdDirPath!,
                                style: DesktopType.code.copyWith(
                                  fontSize: 11.5,
                                ),
                              ),
                              const SizedBox(height: 10),
                              DesktopButton(
                                kind: DesktopButtonKind.secondary,
                                onPressed: _copyPrompt,
                                child: Text(
                                  _copiedPrompt
                                      ? '已复制 AI 开发规范提示词'
                                      : '复制 AI 开发规范提示词',
                                ),
                              ),
                            ],
                          ),
                        ),
                      ] else ...[
                        DesktopFormField(
                          label: '插件名称',
                          required: true,
                          child: DesktopTextInput(
                            controller: _nameController,
                            enabled: !_submitting,
                            hintText: '例如：代码评审助手',
                            onChanged: (v) {
                              _onNameChanged(v);
                              setState(() {});
                            },
                          ),
                        ),
                        const SizedBox(height: 12),
                        DesktopFormField(
                          label: '插件标识 (ID)',
                          required: true,
                          child: DesktopTextInput(
                            controller: _idController,
                            enabled: !_submitting,
                            hintText: 'publisher.plugin-name',
                            onChanged: (_) => setState(() {
                              _idManuallyEdited = true;
                            }),
                          ),
                        ),
                        const SizedBox(height: 12),
                        DesktopFormField(
                          label: '插件简介（可选）',
                          child: DesktopTextInput(
                            controller: _descController,
                            enabled: !_submitting,
                            minLines: 2,
                            maxLines: 3,
                            hintText: '简要说明插件功能与适用场景',
                          ),
                        ),
                        const SizedBox(height: 12),
                        Text(
                          '包含示例能力',
                          style: DesktopType.caption.copyWith(
                            color: tokens.textMuted,
                          ),
                        ),
                        const SizedBox(height: 6),
                        Wrap(
                          spacing: 8,
                          runSpacing: 6,
                          children: [
                            _CapabilityToggleChip(
                              label: 'Skill 技能',
                              selected: _capSkill,
                              onTap: () =>
                                  setState(() => _capSkill = !_capSkill),
                            ),
                            _CapabilityToggleChip(
                              label: 'Hook 钩子',
                              selected: _capHook,
                              onTap: () => setState(() => _capHook = !_capHook),
                            ),
                            _CapabilityToggleChip(
                              label: 'MCP 工具',
                              selected: _capMcp,
                              onTap: () => setState(() => _capMcp = !_capMcp),
                            ),
                            _CapabilityToggleChip(
                              label: 'File Viewer 预览',
                              selected: _capFileViewer,
                              onTap: () => setState(
                                () => _capFileViewer = !_capFileViewer,
                              ),
                            ),
                          ],
                        ),
                      ],
                      if (_error.isNotEmpty) ...[
                        const SizedBox(height: 10),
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
                      onPressed: _submitting
                          ? null
                          : () => Navigator.of(
                              context,
                            ).pop(_createdDirPath != null),
                      child: Text(
                        _createdDirPath != null
                            ? '完成'
                            : (_mode == 'local' ? '关闭' : '取消'),
                      ),
                    ),
                    if (_createdDirPath == null) ...[
                      const SizedBox(width: 8),
                      DesktopButton(
                        kind: DesktopButtonKind.primary,
                        height: 30,
                        onPressed: primaryDisabled
                            ? null
                            : () {
                                if (_mode == 'git') {
                                  unawaited(_submitGit());
                                } else if (_mode == 'local') {
                                  unawaited(_scanLocal());
                                } else {
                                  unawaited(_submitScaffold());
                                }
                              },
                        child: Text(
                          _submitting
                              ? '处理中…'
                              : (_mode == 'local'
                                    ? '扫描插件目录'
                                    : (_mode == 'scaffold' ? '生成模板' : '安装')),
                        ),
                      ),
                    ],
                  ],
                ),
              ),
            ],
          ),
        ),
      ),
    );
  }
}

final class _CapabilityToggleChip extends StatelessWidget {
  const _CapabilityToggleChip({
    required this.label,
    required this.selected,
    required this.onTap,
  });

  final String label;
  final bool selected;
  final VoidCallback onTap;

  @override
  Widget build(BuildContext context) {
    return DesktopButton(
      height: 28,
      selected: selected,
      kind: selected ? DesktopButtonKind.primary : DesktopButtonKind.secondary,
      onPressed: onTap,
      child: Row(
        mainAxisSize: MainAxisSize.min,
        children: [
          if (selected) ...[
            const DesktopIcon(DesktopGlyph.check, size: 12),
            const SizedBox(width: 4),
          ],
          Text(label, style: DesktopType.micro),
        ],
      ),
    );
  }
}

/// 1:1 复刻 Console `PluginSettingsDialog`（440px 弹窗，支持开关/选择/数字/文本/密钥）。
Future<bool> showPluginSettingsDialog(
  BuildContext context, {
  required DesktopData data,
  required UserPluginModel plugin,
}) async {
  final ok = await showDialog<bool>(
    context: context,
    builder: (ctx) => _PluginSettingsDialog(data: data, plugin: plugin),
  );
  return ok == true;
}

final class _PluginSettingsDialog extends StatefulWidget {
  const _PluginSettingsDialog({required this.data, required this.plugin});

  final DesktopData data;
  final UserPluginModel plugin;

  @override
  State<_PluginSettingsDialog> createState() => _PluginSettingsDialogState();
}

final class _PluginSettingsDialogState extends State<_PluginSettingsDialog> {
  final Map<String, TextEditingController> _controllers = {};
  final Map<String, bool> _boolValues = {};
  final Map<String, String> _selectValues = {};
  bool _saving = false;
  String _error = '';

  @override
  void initState() {
    super.initState();
    for (final field in widget.plugin.settingsSchema) {
      final currentVal =
          widget.plugin.settings[field.key] ?? field.defaultValue;
      if (field.type == 'boolean') {
        _boolValues[field.key] = currentVal == true;
      } else if (field.type == 'select' && field.options.isNotEmpty) {
        final raw = currentVal?.toString() ?? '';
        _selectValues[field.key] = field.options.any((o) => o.value == raw)
            ? raw
            : field.options.first.value;
      } else {
        _controllers[field.key] = TextEditingController(
          text: currentVal == null ? '' : '$currentVal',
        );
      }
    }
  }

  @override
  void dispose() {
    for (final c in _controllers.values) {
      c.dispose();
    }
    super.dispose();
  }

  Future<void> _save() async {
    final values = <String, dynamic>{};
    for (final f in widget.plugin.settingsSchema) {
      if (f.type == 'boolean') {
        values[f.key] = _boolValues[f.key] ?? false;
      } else if (f.type == 'select' && f.options.isNotEmpty) {
        values[f.key] = _selectValues[f.key] ?? f.options.first.value;
      } else {
        final text = _controllers[f.key]?.text ?? '';
        if (f.required && text.trim().isEmpty && !f.isSecretField) {
          setState(() => _error = '请填写必填项「${f.label}」');
          return;
        }
        if (f.type == 'number' && text.trim().isNotEmpty) {
          final parsed = num.tryParse(text.trim());
          if (parsed == null) {
            setState(() => _error = '「${f.label}」必须为有效数字');
            return;
          }
          values[f.key] = parsed;
        } else {
          values[f.key] = text;
        }
      }
    }
    setState(() {
      _saving = true;
      _error = '';
    });
    try {
      await desktopSharedApi(widget.data).updatePluginSettings(
        widget.data.endpoint,
        widget.plugin.id,
        values: values,
      );
      if (!mounted) return;
      desktopToast(context, '插件设置已保存');
      Navigator.of(context).pop(true);
    } catch (err) {
      if (mounted) {
        setState(() {
          _error = err.toString().replaceFirst('Exception: ', '');
          _saving = false;
        });
      }
    }
  }

  @override
  Widget build(BuildContext context) {
    final tokens = RcodexDesktopTokens.of(context);
    final maxH = MediaQuery.sizeOf(context).height * 0.88;
    return Dialog(
      backgroundColor: tokens.popover,
      shape: RoundedRectangleBorder(
        borderRadius: BorderRadius.circular(DesktopRadius.xl),
      ),
      child: ConstrainedBox(
        constraints: BoxConstraints(maxWidth: 440, maxHeight: maxH),
        child: Padding(
          padding: const EdgeInsets.all(20),
          child: Column(
            mainAxisSize: MainAxisSize.min,
            crossAxisAlignment: CrossAxisAlignment.stretch,
            children: [
              Text('插件配置 · ${widget.plugin.name}', style: DesktopType.title),
              const SizedBox(height: 12),
              Flexible(
                child: widget.plugin.settingsSchema.isEmpty
                    ? Text(
                        '该插件未声明可配置项。',
                        style: DesktopType.caption.copyWith(
                          color: tokens.textMuted,
                        ),
                      )
                    : SingleChildScrollView(
                        child: Column(
                          crossAxisAlignment: CrossAxisAlignment.stretch,
                          children: [
                            for (final field in widget.plugin.settingsSchema)
                              Padding(
                                padding: const EdgeInsets.only(bottom: 12),
                                child: _buildField(tokens, field),
                              ),
                          ],
                        ),
                      ),
              ),
              if (_error.isNotEmpty) ...[
                const SizedBox(height: 8),
                Text(
                  _error,
                  style: DesktopType.caption.copyWith(
                    color: tokens.semantic(DesktopTone.danger).foreground,
                  ),
                ),
              ],
              const SizedBox(height: 14),
              Row(
                mainAxisAlignment: MainAxisAlignment.end,
                children: [
                  DesktopButton(
                    kind: DesktopButtonKind.ghost,
                    onPressed: _saving
                        ? null
                        : () => Navigator.of(context).pop(false),
                    child: const Text('取消'),
                  ),
                  const SizedBox(width: 8),
                  DesktopButton(
                    kind: DesktopButtonKind.primary,
                    onPressed: _saving ? null : _save,
                    child: Text(_saving ? '保存中…' : '保存配置'),
                  ),
                ],
              ),
            ],
          ),
        ),
      ),
    );
  }

  Widget _buildField(
    RcodexDesktopTokens tokens,
    PluginSettingFieldModel field,
  ) {
    if (field.type == 'boolean') {
      return Row(
        children: [
          Expanded(
            child: Column(
              crossAxisAlignment: CrossAxisAlignment.start,
              children: [
                Text(field.label, style: DesktopType.ui),
                if ((field.description ?? '').isNotEmpty)
                  Text(
                    field.description!,
                    style: DesktopType.micro.copyWith(color: tokens.textMuted),
                  ),
              ],
            ),
          ),
          DesktopSwitch(
            value: _boolValues[field.key] ?? false,
            onChanged: (v) => setState(() => _boolValues[field.key] = v),
          ),
        ],
      );
    }
    if (field.type == 'select' && field.options.isNotEmpty) {
      final current = _selectValues[field.key] ?? field.options.first.value;
      return Column(
        crossAxisAlignment: CrossAxisAlignment.start,
        children: [
          Text(
            '${field.label}${field.required ? ' *' : ''}',
            style: DesktopType.caption,
          ),
          const SizedBox(height: 6),
          if (field.options.length <= 3)
            DesktopSegmentedControl<String>(
              value: current,
              onChanged: (v) => setState(() => _selectValues[field.key] = v),
              options: [
                for (final opt in field.options)
                  (value: opt.value, label: opt.label, icon: null),
              ],
            )
          else
            DropdownButtonFormField<String>(
              initialValue: current,
              items: [
                for (final opt in field.options)
                  DropdownMenuItem(value: opt.value, child: Text(opt.label)),
              ],
              onChanged: (v) {
                if (v != null) setState(() => _selectValues[field.key] = v);
              },
            ),
          if ((field.description ?? '').isNotEmpty) ...[
            const SizedBox(height: 4),
            Text(
              field.description!,
              style: DesktopType.micro.copyWith(color: tokens.textMuted),
            ),
          ],
        ],
      );
    }
    final isConfiguredSecret =
        field.isSecretField &&
        widget.plugin.configuredSecrets.contains(field.key);
    return TextField(
      controller: _controllers[field.key],
      obscureText: field.isSecretField,
      keyboardType: field.type == 'number' ? TextInputType.number : null,
      decoration: InputDecoration(
        labelText: '${field.label}${field.required ? ' *' : ''}',
        hintText: isConfiguredSecret ? '已配置密钥（留空保持不变）' : field.placeholder,
        helperText: field.description,
      ),
    );
  }
}

/// 1:1 复刻 Console `PluginAuditDialog`（右侧 440px 浮层抽屉，支持 Esc 与遮罩关闭）。
final class PluginAuditDrawerOverlay extends StatefulWidget {
  const PluginAuditDrawerOverlay({
    super.key,
    required this.data,
    required this.plugin,
    required this.onClose,
  });

  final DesktopData data;
  final UserPluginModel plugin;
  final VoidCallback onClose;

  @override
  State<PluginAuditDrawerOverlay> createState() =>
      _PluginAuditDrawerOverlayState();
}

final class _PluginAuditDrawerOverlayState
    extends State<PluginAuditDrawerOverlay> {
  List<PluginAuditEntryModel> _logs = const [];
  bool _loading = true;
  String? _error;

  @override
  void initState() {
    super.initState();
    unawaited(_load());
  }

  @override
  void didUpdateWidget(covariant PluginAuditDrawerOverlay oldWidget) {
    super.didUpdateWidget(oldWidget);
    if (oldWidget.plugin.id != widget.plugin.id) {
      unawaited(_load());
    }
  }

  Future<void> _load() async {
    setState(() {
      _loading = true;
      _error = null;
    });
    try {
      final list = await desktopSharedApi(
        widget.data,
      ).fetchPluginAuditLogs(widget.data.endpoint, widget.plugin.id);
      if (mounted) {
        setState(() {
          _logs = list;
          _loading = false;
        });
      }
    } catch (err) {
      if (mounted) {
        setState(() {
          _error = err.toString().replaceFirst('Exception: ', '');
          _loading = false;
        });
      }
    }
  }

  @override
  Widget build(BuildContext context) {
    final tokens = RcodexDesktopTokens.of(context);
    final caps = widget.plugin.declaredCapabilities;
    final allowlist = widget.plugin.networkEgressAllowlist;
    return DesktopSheetOverlay(
      onClose: widget.onClose,
      child: DesktopSheetShell(
        width: 440,
        onClose: widget.onClose,
        header: Row(
          children: [
            DesktopIcon(
              DesktopGlyph.shieldCheck,
              size: 16,
              color: tokens.primary,
            ),
            const SizedBox(width: 8),
            Expanded(
              child: Text(
                '权限与审计 · ${widget.plugin.name}',
                maxLines: 1,
                overflow: TextOverflow.ellipsis,
                style: DesktopType.title,
              ),
            ),
            DesktopIconAction(
              DesktopGlyph.refresh,
              '刷新审计记录',
              () => unawaited(_load()),
            ),
          ],
        ),
        body: ListView(
          padding: const EdgeInsets.all(16),
          children: [
            Text(
              '声明权限清单 (${caps.length})',
              style: DesktopType.caption.copyWith(fontWeight: FontWeight.w600),
            ),
            const SizedBox(height: 8),
            if (caps.isEmpty)
              Text(
                '该插件未声明敏感扩展权限。',
                style: DesktopType.caption.copyWith(color: tokens.textMuted),
              )
            else
              for (final cap in caps)
                Container(
                  margin: const EdgeInsets.only(bottom: 6),
                  padding: const EdgeInsets.symmetric(
                    horizontal: 10,
                    vertical: 7,
                  ),
                  decoration: BoxDecoration(
                    color: tokens.muted.withValues(alpha: 0.35),
                    borderRadius: BorderRadius.circular(DesktopRadius.md),
                    border: Border.all(color: tokens.drawerHairline),
                  ),
                  child: Row(
                    children: [
                      Expanded(
                        child: Text(
                          formatPluginCapabilityLabel(cap, allowlist),
                          style: DesktopType.caption,
                        ),
                      ),
                      if (isHighRiskPluginCapability(cap))
                        const DesktopBadge('高权限', tone: DesktopTone.warning),
                    ],
                  ),
                ),
            const SizedBox(height: 16),
            Divider(height: 1, color: tokens.drawerHairline),
            const SizedBox(height: 14),
            Text(
              '敏感能力调用审计记录 (${_logs.length})',
              style: DesktopType.caption.copyWith(fontWeight: FontWeight.w600),
            ),
            const SizedBox(height: 8),
            if (_loading)
              const Padding(
                padding: EdgeInsets.symmetric(vertical: 24),
                child: Center(child: DesktopSpinner()),
              )
            else if (_error != null)
              DesktopEmpty(
                '无法读取审计记录',
                detail: _error,
                action: DesktopButton(
                  onPressed: _load,
                  child: const Text('重试'),
                ),
              )
            else if (_logs.isEmpty)
              const DesktopEmpty('暂无审计日志', detail: '插件权限变更与敏感能力调用记录将出现在此。')
            else
              for (final item in _logs) ...[
                Padding(
                  padding: const EdgeInsets.symmetric(vertical: 8),
                  child: Column(
                    crossAxisAlignment: CrossAxisAlignment.start,
                    children: [
                      Row(
                        children: [
                          DesktopBadge(item.action),
                          const SizedBox(width: 6),
                          DesktopBadge(
                            item.status == 'denied'
                                ? '已拒绝'
                                : (item.status == 'error' ? '异常' : '通过'),
                            tone: item.status == 'denied'
                                ? DesktopTone.warning
                                : (item.status == 'error'
                                      ? DesktopTone.danger
                                      : DesktopTone.neutral),
                          ),
                          const Spacer(),
                          Text(
                            item.timestamp,
                            style: DesktopType.micro.copyWith(
                              color: tokens.textMuted,
                            ),
                          ),
                        ],
                      ),
                      if ((item.capability ?? '').isNotEmpty) ...[
                        const SizedBox(height: 4),
                        Text(
                          formatPluginCapabilityLabel(
                            item.capability!,
                            allowlist,
                          ),
                          style: DesktopType.caption,
                        ),
                      ],
                      if ((item.detail ?? '').isNotEmpty) ...[
                        const SizedBox(height: 3),
                        Text(
                          item.detail!,
                          style: DesktopType.caption.copyWith(
                            color: tokens.textSecondary,
                          ),
                        ),
                      ],
                    ],
                  ),
                ),
                Divider(height: 1, color: tokens.drawerHairline),
              ],
          ],
        ),
        footer: null,
      ),
    );
  }
}

/// 1:1 复刻 Console `PluginLogsDialog`（576px 弹窗：Hook 运行日志、熔断复位与失败筛选）。
Future<void> showPluginLogsDialog(
  BuildContext context, {
  required DesktopData data,
  required UserPluginModel plugin,
  VoidCallback? onRefresh,
}) => showDialog<void>(
  context: context,
  builder: (ctx) =>
      _PluginLogsDialog(data: data, plugin: plugin, onRefresh: onRefresh),
);

final class _PluginLogsDialog extends StatefulWidget {
  const _PluginLogsDialog({
    required this.data,
    required this.plugin,
    this.onRefresh,
  });

  final DesktopData data;
  final UserPluginModel plugin;
  final VoidCallback? onRefresh;

  @override
  State<_PluginLogsDialog> createState() => _PluginLogsDialogState();
}

final class _PluginLogsDialogState extends State<_PluginLogsDialog> {
  late UserPluginModel _plugin = widget.plugin;
  bool _onlyFailed = false;
  bool _resetting = false;
  bool _refreshing = false;

  Future<void> _refreshPlugin() async {
    if (_refreshing) return;
    setState(() => _refreshing = true);
    try {
      final list = await desktopSharedApi(
        widget.data,
      ).fetchUserPlugins(widget.data.endpoint);
      final updated = list.plugins.where((p) => p.id == _plugin.id).firstOrNull;
      if (mounted) {
        setState(() {
          if (updated != null) _plugin = updated;
          _refreshing = false;
        });
      }
      widget.onRefresh?.call();
    } catch (_) {
      if (mounted) setState(() => _refreshing = false);
    }
  }

  Future<void> _resetCircuit() async {
    if (_resetting) return;
    setState(() => _resetting = true);
    try {
      final res = await desktopSharedApi(
        widget.data,
      ).resetPluginHooks(widget.data.endpoint, _plugin.id);
      if (!mounted) return;
      if (res.plugin != null) _plugin = res.plugin!;
      desktopToast(context, '已重置熔断状态');
      setState(() => _resetting = false);
      widget.onRefresh?.call();
    } catch (err) {
      if (mounted) {
        setState(() => _resetting = false);
        desktopToast(context, '重置失败：$err');
      }
    }
  }

  @override
  Widget build(BuildContext context) {
    final tokens = RcodexDesktopTokens.of(context);
    final danger = tokens.semantic(DesktopTone.danger);
    final allLogs = _plugin.recentLogs;
    final logs = _onlyFailed
        ? allLogs
              .where(
                (e) =>
                    e.status == 'error' ||
                    e.status == 'failed' ||
                    e.status == 'timeout',
              )
              .toList(growable: false)
        : allLogs;

    return Dialog(
      backgroundColor: tokens.popover,
      shape: RoundedRectangleBorder(
        borderRadius: BorderRadius.circular(DesktopRadius.xl),
      ),
      child: ConstrainedBox(
        constraints: const BoxConstraints(maxWidth: 576, maxHeight: 600),
        child: Padding(
          padding: const EdgeInsets.all(20),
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
                          '执行日志 · ${_plugin.name}',
                          style: DesktopType.title,
                        ),
                        Text(
                          '展示最近 20 条运行记录，敏感字段已自动脱敏。',
                          style: DesktopType.micro.copyWith(
                            color: tokens.textMuted,
                          ),
                        ),
                      ],
                    ),
                  ),
                  DesktopIconAction(
                    DesktopGlyph.refresh,
                    '刷新日志',
                    _refreshing ? null : () => unawaited(_refreshPlugin()),
                  ),
                  DesktopIconAction(
                    DesktopGlyph.close,
                    '关闭',
                    () => Navigator.of(context).pop(),
                  ),
                ],
              ),
              if ((_plugin.manifestError ?? '').trim().isNotEmpty) ...[
                const SizedBox(height: 10),
                Container(
                  padding: const EdgeInsets.all(10),
                  decoration: BoxDecoration(
                    color: danger.soft,
                    borderRadius: BorderRadius.circular(DesktopRadius.md),
                    border: Border.all(color: danger.border),
                  ),
                  child: Text(
                    '清单解析异常：${_plugin.manifestError}',
                    style: DesktopType.caption.copyWith(
                      color: danger.foreground,
                    ),
                  ),
                ),
              ],
              if (_plugin.circuitOpen &&
                  (_plugin.manifestError ?? '').trim().isEmpty) ...[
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
                  child: Row(
                    children: [
                      Expanded(
                        child: Text(
                          '连续执行失败已触发安全熔断保护',
                          style: DesktopType.caption.copyWith(
                            color: danger.foreground,
                          ),
                        ),
                      ),
                      DesktopButton(
                        kind: DesktopButtonKind.secondary,
                        height: 26,
                        onPressed: _resetting
                            ? null
                            : () => unawaited(_resetCircuit()),
                        child: Text(_resetting ? '重置中…' : '重置熔断'),
                      ),
                    ],
                  ),
                ),
              ],
              const SizedBox(height: 10),
              Row(
                children: [
                  const Text('仅显示失败与超时', style: DesktopType.caption),
                  const SizedBox(width: 8),
                  DesktopSwitch(
                    value: _onlyFailed,
                    onChanged: (v) => setState(() => _onlyFailed = v),
                  ),
                  const Spacer(),
                  Text(
                    '共 ${logs.length} 条',
                    style: DesktopType.micro.copyWith(color: tokens.textMuted),
                  ),
                ],
              ),
              const SizedBox(height: 8),
              Expanded(
                child: logs.isEmpty
                    ? const DesktopEmpty('暂无执行日志', detail: '插件异步任务执行记录将展示在此处。')
                    : ListView.separated(
                        itemCount: logs.length,
                        separatorBuilder: (_, _) =>
                            Divider(height: 1, color: tokens.drawerHairline),
                        itemBuilder: (ctx, i) {
                          final item = logs[i];
                          final ok = item.status == 'success';
                          return Padding(
                            padding: const EdgeInsets.symmetric(vertical: 8),
                            child: Column(
                              crossAxisAlignment: CrossAxisAlignment.start,
                              children: [
                                Row(
                                  children: [
                                    DesktopBadge(
                                      ok
                                          ? '成功'
                                          : (item.status == 'timeout'
                                                ? '超时'
                                                : '失败'),
                                      tone: ok
                                          ? DesktopTone.success
                                          : DesktopTone.danger,
                                    ),
                                    const SizedBox(width: 8),
                                    Expanded(
                                      child: Text(
                                        formatPluginEventLabel(item.event),
                                        style: DesktopType.ui,
                                      ),
                                    ),
                                    if (item.durationMs != null)
                                      Text(
                                        '${item.durationMs}ms · ',
                                        style: DesktopType.code.copyWith(
                                          fontSize: 10.5,
                                          color: tokens.textMuted,
                                        ),
                                      ),
                                    Text(
                                      item.timestamp ?? '—',
                                      style: DesktopType.micro.copyWith(
                                        color: tokens.textMuted,
                                      ),
                                    ),
                                  ],
                                ),
                                if ((item.error ?? '').isNotEmpty) ...[
                                  const SizedBox(height: 4),
                                  Text(
                                    item.error!,
                                    style: DesktopType.code.copyWith(
                                      fontSize: 11,
                                      color: danger.foreground,
                                    ),
                                  ),
                                ],
                                if ((item.output ?? '').isNotEmpty) ...[
                                  const SizedBox(height: 4),
                                  Text(
                                    item.output!,
                                    maxLines: 3,
                                    overflow: TextOverflow.ellipsis,
                                    style: DesktopType.caption.copyWith(
                                      color: tokens.textSecondary,
                                    ),
                                  ),
                                ],
                              ],
                            ),
                          );
                        },
                      ),
              ),
            ],
          ),
        ),
      ),
    );
  }
}

/// 弹窗形式承载的非整页插件面板（modal / drawer / popover 兜底）。
Future<void> showPluginPanelSandboxDialog(
  BuildContext context, {
  required DesktopData data,
  required UserPluginModel plugin,
  required PluginPanelDefModel panel,
  DesktopHtmlWebViewBuilder? webViewBuilder,
}) => showDialog<void>(
  context: context,
  builder: (ctx) {
    final tokens = RcodexDesktopTokens.of(ctx);
    final viewport = MediaQuery.sizeOf(ctx);
    return Dialog(
      backgroundColor: tokens.popover,
      shape: RoundedRectangleBorder(
        borderRadius: BorderRadius.circular(DesktopRadius.xl),
      ),
      child: SizedBox(
        width: viewport.width < 920 ? viewport.width * 0.9 : 860,
        height: viewport.height * 0.78,
        child: Column(
          crossAxisAlignment: CrossAxisAlignment.stretch,
          children: [
            Container(
              height: 44,
              padding: const EdgeInsets.symmetric(horizontal: 14),
              decoration: BoxDecoration(
                border: Border(
                  bottom: BorderSide(color: tokens.drawerHairline),
                ),
              ),
              child: Row(
                children: [
                  const DesktopIcon(DesktopGlyph.puzzle, size: 15),
                  const SizedBox(width: 8),
                  Expanded(
                    child: Text(
                      '${plugin.name} · ${panel.title}',
                      maxLines: 1,
                      overflow: TextOverflow.ellipsis,
                      style: DesktopType.ui.copyWith(
                        fontWeight: FontWeight.w600,
                      ),
                    ),
                  ),
                  DesktopIconAction(
                    DesktopGlyph.close,
                    '关闭',
                    () => Navigator.of(ctx).pop(),
                  ),
                ],
              ),
            ),
            Expanded(
              child: DesktopPluginPanelSandbox(
                data: data,
                plugin: plugin,
                panel: panel,
                onDisabled: () => Navigator.of(ctx).pop(),
                webViewBuilder: webViewBuilder,
              ),
            ),
          ],
        ),
      ),
    );
  },
);
