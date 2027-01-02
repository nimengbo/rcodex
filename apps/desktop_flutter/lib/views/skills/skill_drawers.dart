/// 技能编辑（Markdown/Git 双 Tab）、520px 双方式纳管、4 维作用域绑定与 MCP 配置抽屉。
library;

import 'dart:async';
import 'dart:convert';

import 'package:flutter/material.dart';

import 'package:rcodex_protocol/models/skill_center.dart';
import 'package:rcodex_protocol/services/gateway_api.dart';
import 'package:rcodex_protocol/services/gateway_endpoint.dart';
import 'package:rcodex_ui_kit/rcodex_ui_kit.dart';

import '../../gateway/desktop_data.dart';
import '../desktop_view_parts.dart';

/// 技能新建/编辑右侧 440px 抽屉（新建支持 Markdown / Git 导入双 Tab + 脏草稿拦截）。
final class SkillEditorDrawer extends StatefulWidget {
  const SkillEditorDrawer({
    super.key,
    required this.data,
    this.initial,
    required this.onClose,
    required this.onSaved,
  });

  final DesktopData data;
  final SkillCenterSkillModel? initial;
  final VoidCallback onClose;
  final VoidCallback onSaved;

  @override
  State<SkillEditorDrawer> createState() => _SkillEditorDrawerState();
}

final class _SkillEditorDrawerState extends State<SkillEditorDrawer> {
  String _createMode = 'markdown';
  final _idController = TextEditingController();
  final _nameController = TextEditingController();
  final _descController = TextEditingController();
  final _markdownController = TextEditingController();
  final _repoUrlController = TextEditingController();
  final _gitRefController = TextEditingController();
  final _subdirController = TextEditingController();
  bool _enabled = true;
  bool _saving = false;

  late String _initName;
  late String _initDesc;
  late String _initMarkdown;
  late bool _initEnabled;

  @override
  void initState() {
    super.initState();
    final item = widget.initial;
    _initName = item?.name ?? '';
    _initDesc = item?.description ?? '';
    _initMarkdown = item?.markdown ?? '';
    _initEnabled = item?.enabled ?? true;

    if (item != null) {
      _idController.text = item.id;
      _nameController.text = _initName;
      _descController.text = _initDesc;
      _markdownController.text = _initMarkdown;
      _enabled = _initEnabled;
    }
  }

  @override
  void dispose() {
    _idController.dispose();
    _nameController.dispose();
    _descController.dispose();
    _markdownController.dispose();
    _repoUrlController.dispose();
    _gitRefController.dispose();
    _subdirController.dispose();
    super.dispose();
  }

  bool get _hasDirtyDraft {
    if (widget.initial?.readonly == true) return false;
    return _nameController.text != _initName ||
        _descController.text != _initDesc ||
        _markdownController.text != _initMarkdown ||
        _enabled != _initEnabled ||
        _repoUrlController.text.isNotEmpty;
  }

  Future<void> _requestClose() async {
    if (_saving) return;
    if (_hasDirtyDraft) {
      final discard = await _confirmDiscard(context);
      if (!discard || !mounted) return;
    }
    widget.onClose();
  }

  Future<void> _save() async {
    final name = _nameController.text.trim();
    if (widget.initial == null && _createMode == 'git') {
      final repo = _repoUrlController.text.trim();
      if (repo.isEmpty) {
        desktopToast(context, '请填写 Git 仓库地址');
        return;
      }
    } else if (name.isEmpty) {
      desktopToast(context, '请填写技能名称');
      return;
    }

    setState(() => _saving = true);
    try {
      final api = desktopSharedApi(widget.data);
      if (widget.initial == null) {
        final baseName = name.isEmpty ? 'imported-skill' : name;
        final rawId = _idController.text.trim().isEmpty
            ? baseName.toLowerCase().replaceAll(RegExp(r'[^a-z0-9_-]+'), '-')
            : _idController.text.trim();
        await api.createSkillCenterSkill(
          widget.data.endpoint,
          CreateSkillRequest(
            id: rawId,
            name: baseName,
            description: _descController.text.trim(),
            markdown: _createMode == 'markdown'
                ? _markdownController.text
                : null,
            repoUrl: _createMode == 'git'
                ? _repoUrlController.text.trim()
                : null,
            gitRef:
                _createMode == 'git' && _gitRefController.text.trim().isNotEmpty
                ? _gitRefController.text.trim()
                : null,
            subdir:
                _createMode == 'git' && _subdirController.text.trim().isNotEmpty
                ? _subdirController.text.trim()
                : null,
          ),
        );
      } else {
        await api.updateSkillCenterSkill(
          widget.data.endpoint,
          widget.initial!.id,
          UpdateSkillRequest(
            name: name,
            description: _descController.text.trim(),
            enabled: _enabled,
            markdown: _markdownController.text,
          ),
        );
      }
      if (!mounted) return;
      desktopToast(context, widget.initial == null ? '技能已创建' : '技能已保存');
      widget.onSaved();
    } catch (err) {
      if (mounted) {
        desktopToast(context, '保存失败：$err');
        setState(() => _saving = false);
      }
    }
  }

  @override
  Widget build(BuildContext context) {
    final readonly = widget.initial?.readonly == true;
    return _DrawerShell(
      width: 440,
      title: widget.initial == null ? '新建技能' : (readonly ? '查看技能详情' : '编辑技能'),
      onClose: _requestClose,
      footer: readonly
          ? null
          : Row(
              mainAxisAlignment: MainAxisAlignment.end,
              children: [
                DesktopButton(
                  kind: DesktopButtonKind.ghost,
                  onPressed: _saving ? null : _requestClose,
                  child: const Text('取消'),
                ),
                const SizedBox(width: 8),
                DesktopButton(
                  kind: DesktopButtonKind.primary,
                  onPressed: _saving ? null : _save,
                  child: Text(_saving ? '保存中…' : '保存技能'),
                ),
              ],
            ),
      child: Column(
        crossAxisAlignment: CrossAxisAlignment.stretch,
        children: [
          if (widget.initial == null) ...[
            DesktopSegmentedControl<String>(
              value: _createMode,
              onChanged: (v) => setState(() => _createMode = v),
              options: const [
                (value: 'markdown', label: 'Markdown 编写', icon: null),
                (value: 'git', label: 'Git 仓库导入', icon: null),
              ],
            ),
            const SizedBox(height: 12),
            TextField(
              controller: _idController,
              decoration: const InputDecoration(
                labelText: '技能 ID（可选，自动生成 slug）',
              ),
            ),
            const SizedBox(height: 10),
          ] else ...[
            Row(
              children: [
                const Expanded(child: Text('启用该技能')),
                DesktopSwitch(
                  value: _enabled,
                  onChanged: readonly
                      ? (_) {}
                      : (v) => setState(() => _enabled = v),
                ),
              ],
            ),
            const SizedBox(height: 10),
          ],
          TextField(
            controller: _nameController,
            readOnly: readonly,
            decoration: const InputDecoration(labelText: '技能名称'),
          ),
          const SizedBox(height: 10),
          TextField(
            controller: _descController,
            readOnly: readonly,
            maxLines: 2,
            decoration: const InputDecoration(labelText: '简要说明'),
          ),
          const SizedBox(height: 10),
          if (widget.initial == null && _createMode == 'git') ...[
            TextField(
              controller: _repoUrlController,
              decoration: const InputDecoration(
                labelText: 'Git 仓库地址',
                hintText: 'https://github.com/org/skills.git',
              ),
            ),
            const SizedBox(height: 10),
            TextField(
              controller: _gitRefController,
              decoration: const InputDecoration(labelText: '分支 / Tag（可选）'),
            ),
            const SizedBox(height: 10),
            TextField(
              controller: _subdirController,
              decoration: const InputDecoration(labelText: '子目录路径（可选）'),
            ),
          ] else
            TextField(
              controller: _markdownController,
              readOnly: readonly,
              minLines: 10,
              maxLines: 18,
              style: DesktopType.code.copyWith(fontSize: 12),
              decoration: const InputDecoration(
                labelText: 'SKILL.md 指令正文',
                alignLabelWithHint: true,
              ),
            ),
        ],
      ),
    );
  }
}

/// 本机技能发现与双方式（移动 / 软链）纳管 520px 抽屉。
final class SkillAdoptDrawer extends StatefulWidget {
  const SkillAdoptDrawer({
    super.key,
    required this.data,
    required this.onClose,
    required this.onAdopted,
  });

  final DesktopData data;
  final VoidCallback onClose;
  final VoidCallback onAdopted;

  @override
  State<SkillAdoptDrawer> createState() => _SkillAdoptDrawerState();
}

final class _SkillAdoptDrawerState extends State<SkillAdoptDrawer> {
  List<LocalSkillCandidateModel> _candidates = const [];
  bool _loading = true;
  String _adoptMode = 'move';
  String? _adoptingPath;

  @override
  void initState() {
    super.initState();
    unawaited(_scan());
  }

  Future<void> _scan() async {
    setState(() => _loading = true);
    try {
      final list = await desktopSharedApi(
        widget.data,
      ).fetchSkillCenterLocalCandidates(widget.data.endpoint);
      if (mounted) {
        setState(() {
          _candidates = list;
          _loading = false;
        });
      }
    } catch (_) {
      if (mounted) setState(() => _loading = false);
    }
  }

  Future<void> _adopt(LocalSkillCandidateModel item) async {
    setState(() => _adoptingPath = item.sourcePath);
    try {
      await desktopSharedApi(widget.data).adoptLocalSkill(
        widget.data.endpoint,
        AdoptLocalSkillRequest(
          sourcePath: item.sourcePath,
          id: item.suggestedId,
          mode: _adoptMode,
          name: item.name,
          description: item.description,
        ),
      );
      if (!mounted) return;
      desktopToast(context, '已纳管技能「${item.name}」');
      widget.onAdopted();
      await _scan();
    } catch (err) {
      if (mounted) desktopToast(context, '纳管失败：$err');
    } finally {
      if (mounted) setState(() => _adoptingPath = null);
    }
  }

  @override
  Widget build(BuildContext context) {
    final tokens = RcodexDesktopTokens.of(context);
    return _DrawerShell(
      width: 520,
      title: '发现并纳管本地技能',
      onClose: widget.onClose,
      child: Column(
        crossAxisAlignment: CrossAxisAlignment.stretch,
        children: [
          Text('选择纳管方式', style: DesktopType.caption),
          const SizedBox(height: 8),
          Row(
            children: [
              Expanded(
                child: _AdoptModeCard(
                  title: '移动并统一托管',
                  subtitle: '迁入技能库统一管理并同步至各工具',
                  selected: _adoptMode == 'move',
                  onTap: () => setState(() => _adoptMode = 'move'),
                ),
              ),
              const SizedBox(width: 10),
              Expanded(
                child: _AdoptModeCard(
                  title: '保留原路径软链',
                  subtitle: '保留原始文件位置并建立关联引用',
                  selected: _adoptMode == 'symlink',
                  onTap: () => setState(() => _adoptMode = 'symlink'),
                ),
              ),
            ],
          ),
          const SizedBox(height: 14),
          if (_loading)
            const Padding(
              padding: EdgeInsets.symmetric(vertical: 40),
              child: Center(child: DesktopSpinner()),
            )
          else if (_candidates.isEmpty)
            const Padding(
              padding: EdgeInsets.symmetric(vertical: 40),
              child: DesktopEmpty(
                '本地暂未发现待纳管技能',
                detail: '本机工具目录中的技能已全部纳管，或暂未扫描到候选技能。',
              ),
            )
          else
            for (final c in _candidates)
              Padding(
                padding: const EdgeInsets.only(bottom: 10),
                child: DesktopCard(
                  padding: const EdgeInsets.all(12),
                  child: Row(
                    children: [
                      Expanded(
                        child: Column(
                          crossAxisAlignment: CrossAxisAlignment.start,
                          children: [
                            Row(
                              children: [
                                DesktopBadge(c.source),
                                const SizedBox(width: 6),
                                Expanded(
                                  child: Text(
                                    c.name,
                                    maxLines: 1,
                                    overflow: TextOverflow.ellipsis,
                                    style: DesktopType.body.copyWith(
                                      fontSize: 13,
                                      fontWeight: FontWeight.w600,
                                    ),
                                  ),
                                ),
                              ],
                            ),
                            const SizedBox(height: 4),
                            Text(
                              c.sourcePath,
                              maxLines: 1,
                              overflow: TextOverflow.ellipsis,
                              style: DesktopType.code.copyWith(
                                fontSize: 11,
                                color: tokens.textMuted,
                              ),
                            ),
                          ],
                        ),
                      ),
                      const SizedBox(width: 8),
                      DesktopButton(
                        kind: DesktopButtonKind.primary,
                        height: 28,
                        onPressed: _adoptingPath == c.sourcePath
                            ? null
                            : () => _adopt(c),
                        child: Text(
                          _adoptingPath == c.sourcePath
                              ? '纳管中…'
                              : (_adoptMode == 'move' ? '移动纳管' : '软链纳管'),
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
}

final class _AdoptModeCard extends StatelessWidget {
  const _AdoptModeCard({
    required this.title,
    required this.subtitle,
    required this.selected,
    required this.onTap,
  });

  final String title;
  final String subtitle;
  final bool selected;
  final VoidCallback onTap;

  @override
  Widget build(BuildContext context) {
    final tokens = RcodexDesktopTokens.of(context);
    return InkWell(
      onTap: onTap,
      borderRadius: BorderRadius.circular(DesktopRadius.md),
      child: Container(
        padding: const EdgeInsets.all(10),
        decoration: BoxDecoration(
          color: selected ? tokens.secondary : tokens.card,
          borderRadius: BorderRadius.circular(DesktopRadius.md),
          border: Border.all(
            color: selected ? tokens.primary : tokens.drawerHairline,
          ),
        ),
        child: Column(
          crossAxisAlignment: CrossAxisAlignment.start,
          children: [
            Text(
              title,
              style: DesktopType.body.copyWith(
                fontSize: 12.5,
                fontWeight: FontWeight.w600,
              ),
            ),
            const SizedBox(height: 3),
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
    );
  }
}

/// 技能 4 维作用域绑定 440px 抽屉（项目 / 智能体 / 协作群 / 会话）。
final class SkillBindingsDrawer extends StatefulWidget {
  const SkillBindingsDrawer({
    super.key,
    required this.data,
    required this.skill,
    required this.onClose,
    required this.onSaved,
  });

  final DesktopData data;
  final SkillCenterSkillModel skill;
  final VoidCallback onClose;
  final VoidCallback onSaved;

  @override
  State<SkillBindingsDrawer> createState() => _SkillBindingsDrawerState();
}

final class _SkillBindingsDrawerState extends State<SkillBindingsDrawer> {
  late String _scope = widget.skill.bindings.scope;
  String _dimensionTab = 'projects';
  late final Set<String> _projectIds = {...widget.skill.bindings.projectIds};
  late final Set<String> _botIds = {...widget.skill.bindings.botIds};
  late final Set<String> _groupIds = {...widget.skill.bindings.groupIds};
  late final Set<String> _workspacePaths = {
    ...widget.skill.bindings.workspacePaths,
  };

  List<({String id, String name})> _projects = const [];
  List<({String id, String name})> _bots = const [];
  List<({String id, String name})> _groups = const [];
  List<({String id, String name})> _workspaces = const [];
  bool _loadingOptions = true;
  bool _saving = false;

  @override
  void initState() {
    super.initState();
    unawaited(_loadOptions());
  }

  Future<void> _loadOptions() async {
    try {
      final api = desktopSharedApi(widget.data);
      final client = widget.data.api.environment.httpClient;
      final projectsFuture = client
          .get(
            GatewayEndpoint.buildHttpUri(
              widget.data.endpoint,
              '/memory/projects',
            ),
            headers: {
              'Accept': 'application/json',
              if (widget.data.endpoint.token.trim().isNotEmpty)
                'Authorization': 'Bearer ${widget.data.endpoint.token.trim()}',
            },
          )
          .then((res) {
            if (res.statusCode >= 200 && res.statusCode < 300) {
              final map = jsonDecode(utf8.decode(res.bodyBytes)) as Map;
              final list = (map['projects'] as List?) ?? const [];
              return list
                  .whereType<Map>()
                  .map(
                    (p) => (
                      id: '${p['id'] ?? ''}',
                      name: '${p['name'] ?? p['id'] ?? '项目'}',
                    ),
                  )
                  .where((p) => p.id.isNotEmpty)
                  .toList(growable: false);
            }
            return const <({String id, String name})>[];
          })
          .catchError((_) => const <({String id, String name})>[]);

      final sessionsFuture = client
          .get(
            GatewayEndpoint.buildHttpUri(widget.data.endpoint, '/sessions'),
            headers: {
              'Accept': 'application/json',
              if (widget.data.endpoint.token.trim().isNotEmpty)
                'Authorization': 'Bearer ${widget.data.endpoint.token.trim()}',
            },
          )
          .then((res) {
            if (res.statusCode >= 200 && res.statusCode < 300) {
              final map = jsonDecode(utf8.decode(res.bodyBytes)) as Map;
              final list = (map['sessions'] as List?) ?? const [];
              final seenWs = <String>{};
              return list
                  .whereType<Map>()
                  .map(
                    (s) => (
                      id: '${s['workspace'] ?? ''}',
                      name:
                          '${s['title'] ?? s['id'] ?? '会话'} (${s['workspace'] ?? ''})',
                    ),
                  )
                  .where((s) => s.id.trim().isNotEmpty && seenWs.add(s.id))
                  .toList(growable: false);
            }
            return const <({String id, String name})>[];
          })
          .catchError((_) => const <({String id, String name})>[]);

      final botsFuture = api
          .fetchTaskBots(widget.data.endpoint)
          .then((list) => [for (final b in list) (id: b.id, name: b.name)])
          .catchError((_) => const <({String id, String name})>[]);
      final groupsFuture = api
          .fetchBotGroups(widget.data.endpoint)
          .then((list) => [for (final g in list) (id: g.id, name: g.name)])
          .catchError((_) => const <({String id, String name})>[]);

      final results = await Future.wait([
        projectsFuture,
        botsFuture,
        groupsFuture,
        sessionsFuture,
      ]);
      if (!mounted) return;
      setState(() {
        _projects = results[0];
        _bots = results[1];
        _groups = results[2];
        _workspaces = results[3];
        _loadingOptions = false;
      });
    } catch (_) {
      if (mounted) setState(() => _loadingOptions = false);
    }
  }

  bool get _hasDirtyDraft =>
      _scope != widget.skill.bindings.scope ||
      _projectIds.length != widget.skill.bindings.projectIds.length ||
      _botIds.length != widget.skill.bindings.botIds.length ||
      _groupIds.length != widget.skill.bindings.groupIds.length ||
      _workspacePaths.length != widget.skill.bindings.workspacePaths.length;

  Future<void> _requestClose() async {
    if (_saving) return;
    if (_hasDirtyDraft) {
      final discard = await _confirmDiscard(context);
      if (!discard || !mounted) return;
    }
    widget.onClose();
  }

  Future<void> _save() async {
    setState(() => _saving = true);
    try {
      await desktopSharedApi(widget.data).updateSkillCenterSkill(
        widget.data.endpoint,
        widget.skill.id,
        UpdateSkillRequest(
          bindings: SkillBindingsModel(
            scope: _scope,
            runtimes: widget.skill.bindings.runtimes,
            projectIds: _projectIds.toList(),
            workspacePaths: _workspacePaths.toList(),
            botIds: _botIds.toList(),
            groupIds: _groupIds.toList(),
          ),
        ),
      );
      if (!mounted) return;
      desktopToast(context, '绑定作用域已保存');
      widget.onSaved();
    } catch (err) {
      if (mounted) {
        desktopToast(context, '保存失败：$err');
        setState(() => _saving = false);
      }
    }
  }

  @override
  Widget build(BuildContext context) {
    final tokens = RcodexDesktopTokens.of(context);
    final (options, selectedSet) = switch (_dimensionTab) {
      'projects' => (_projects, _projectIds),
      'bots' => (_bots, _botIds),
      'groups' => (_groups, _groupIds),
      _ => (_workspaces, _workspacePaths),
    };

    return _DrawerShell(
      width: 460,
      title: '技能作用域绑定 · ${widget.skill.name}',
      onClose: _requestClose,
      footer: Row(
        mainAxisAlignment: MainAxisAlignment.end,
        children: [
          DesktopButton(
            kind: DesktopButtonKind.ghost,
            onPressed: _saving ? null : _requestClose,
            child: const Text('取消'),
          ),
          const SizedBox(width: 8),
          DesktopButton(
            kind: DesktopButtonKind.primary,
            onPressed: _saving ? null : _save,
            child: Text(_saving ? '保存中…' : '保存绑定'),
          ),
        ],
      ),
      child: Column(
        crossAxisAlignment: CrossAxisAlignment.start,
        children: [
          Text('生效方式', style: DesktopType.caption),
          const SizedBox(height: 8),
          DesktopSegmentedControl<String>(
            value: _scope,
            onChanged: (v) => setState(() => _scope = v),
            options: const [
              (value: 'global', label: '全局生效', icon: null),
              (value: 'scoped', label: '按作用域绑定', icon: null),
            ],
          ),
          if (_scope == 'scoped') ...[
            const SizedBox(height: 14),
            SingleChildScrollView(
              scrollDirection: Axis.horizontal,
              child: DesktopSegmentedControl<String>(
                value: _dimensionTab,
                onChanged: (v) => setState(() => _dimensionTab = v),
                options: [
                  (
                    value: 'projects',
                    label: '项目 (${_projectIds.length})',
                    icon: null,
                  ),
                  (value: 'bots', label: '智能体 (${_botIds.length})', icon: null),
                  (
                    value: 'groups',
                    label: '协作群 (${_groupIds.length})',
                    icon: null,
                  ),
                  (
                    value: 'sessions',
                    label: '会话 (${_workspacePaths.length})',
                    icon: null,
                  ),
                ],
              ),
            ),
            const SizedBox(height: 10),
            if (_loadingOptions)
              const Padding(
                padding: EdgeInsets.symmetric(vertical: 24),
                child: Center(child: DesktopSpinner()),
              )
            else if (options.isEmpty)
              Padding(
                padding: const EdgeInsets.symmetric(vertical: 24),
                child: Center(
                  child: Text(
                    '当前维度暂无可勾选项',
                    style: DesktopType.caption.copyWith(
                      color: tokens.textMuted,
                    ),
                  ),
                ),
              )
            else
              for (final item in options)
                CheckboxListTile(
                  dense: true,
                  contentPadding: EdgeInsets.zero,
                  value: selectedSet.contains(item.id),
                  onChanged: (checked) => setState(() {
                    if (checked == true) {
                      selectedSet.add(item.id);
                    } else {
                      selectedSet.remove(item.id);
                    }
                  }),
                  title: Text(
                    item.name,
                    maxLines: 1,
                    overflow: TextOverflow.ellipsis,
                  ),
                ),
          ],
        ],
      ),
    );
  }
}

/// MCP 工具服务新建/编辑右侧 440px 抽屉（Stdio / HTTP / SSE + 环境变量/请求头键值增删 + 脏草稿拦截）。
final class McpEditorDrawer extends StatefulWidget {
  const McpEditorDrawer({
    super.key,
    required this.data,
    this.initial,
    required this.onClose,
    required this.onSaved,
  });

  final DesktopData data;
  final SkillCenterMcpServerModel? initial;
  final VoidCallback onClose;
  final VoidCallback onSaved;

  @override
  State<McpEditorDrawer> createState() => _McpEditorDrawerState();
}

final class _McpEditorDrawerState extends State<McpEditorDrawer> {
  final _idController = TextEditingController();
  final _nameController = TextEditingController();
  final _commandController = TextEditingController();
  final _argsController = TextEditingController();
  final _urlController = TextEditingController();
  String _transport = 'stdio';
  final List<({TextEditingController k, TextEditingController v})> _kvRows = [];
  bool _saving = false;

  late String _initName;
  late String _initTransport;

  @override
  void initState() {
    super.initState();
    final item = widget.initial;
    _initName = item?.name ?? '';
    _initTransport = item?.transport ?? 'stdio';
    if (item != null) {
      _idController.text = item.id;
      _nameController.text = item.name;
      _transport = item.transport;
      _commandController.text = item.command ?? '';
      _argsController.text = item.args.join(' ');
      _urlController.text = item.url ?? '';
      final sourceMap = item.transport == 'stdio' ? item.env : item.headers;
      for (final entry in sourceMap.entries) {
        _kvRows.add((
          k: TextEditingController(text: entry.key),
          v: TextEditingController(text: entry.value),
        ));
      }
    }
  }

  @override
  void dispose() {
    _idController.dispose();
    _nameController.dispose();
    _commandController.dispose();
    _argsController.dispose();
    _urlController.dispose();
    for (final row in _kvRows) {
      row.k.dispose();
      row.v.dispose();
    }
    super.dispose();
  }

  bool get _hasDirtyDraft =>
      _nameController.text != _initName || _transport != _initTransport;

  Future<void> _requestClose() async {
    if (_saving) return;
    if (_hasDirtyDraft) {
      final discard = await _confirmDiscard(context);
      if (!discard || !mounted) return;
    }
    widget.onClose();
  }

  Future<void> _save() async {
    final name = _nameController.text.trim();
    if (name.isEmpty) {
      desktopToast(context, '请填写 MCP 服务名称');
      return;
    }
    setState(() => _saving = true);
    try {
      final api = desktopSharedApi(widget.data);
      final args = _argsController.text
          .trim()
          .split(RegExp(r'\s+'))
          .where((s) => s.isNotEmpty)
          .toList();
      final kvMap = <String, String>{
        for (final row in _kvRows)
          if (row.k.text.trim().isNotEmpty)
            row.k.text.trim(): row.v.text.trim(),
      };
      if (widget.initial == null) {
        final id = _idController.text.trim().isEmpty
            ? name.toLowerCase().replaceAll(RegExp(r'[^a-z0-9_-]+'), '-')
            : _idController.text.trim();
        await api.createSkillCenterMcpServer(
          widget.data.endpoint,
          CreateMcpServerRequest(
            id: id,
            name: name,
            transport: _transport,
            command: _transport == 'stdio'
                ? _commandController.text.trim()
                : null,
            args: _transport == 'stdio' ? args : null,
            env: _transport == 'stdio' ? kvMap : null,
            url: _transport != 'stdio' ? _urlController.text.trim() : null,
            headers: _transport != 'stdio' ? kvMap : null,
          ),
        );
      } else {
        await api.updateSkillCenterMcpServer(
          widget.data.endpoint,
          widget.initial!.id,
          UpdateMcpServerRequest(
            name: name,
            transport: _transport,
            command: _transport == 'stdio'
                ? _commandController.text.trim()
                : null,
            args: _transport == 'stdio' ? args : null,
            env: _transport == 'stdio' ? kvMap : null,
            url: _transport != 'stdio' ? _urlController.text.trim() : null,
            headers: _transport != 'stdio' ? kvMap : null,
          ),
        );
      }
      if (!mounted) return;
      desktopToast(context, 'MCP 服务已保存');
      widget.onSaved();
    } catch (err) {
      if (mounted) {
        desktopToast(context, '保存失败：$err');
        setState(() => _saving = false);
      }
    }
  }

  @override
  Widget build(BuildContext context) {
    return _DrawerShell(
      width: 440,
      title: widget.initial == null ? '新增 MCP 服务' : '编辑 MCP 服务',
      onClose: _requestClose,
      footer: Row(
        mainAxisAlignment: MainAxisAlignment.end,
        children: [
          DesktopButton(
            kind: DesktopButtonKind.ghost,
            onPressed: _saving ? null : _requestClose,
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
      child: Column(
        crossAxisAlignment: CrossAxisAlignment.stretch,
        children: [
          if (widget.initial == null) ...[
            TextField(
              controller: _idController,
              decoration: const InputDecoration(labelText: '服务 ID（可选）'),
            ),
            const SizedBox(height: 10),
          ],
          TextField(
            controller: _nameController,
            decoration: const InputDecoration(labelText: '服务名称'),
          ),
          const SizedBox(height: 12),
          Text('传输协议', style: DesktopType.caption),
          const SizedBox(height: 6),
          DesktopSegmentedControl<String>(
            value: _transport,
            onChanged: (v) => setState(() => _transport = v),
            options: const [
              (value: 'stdio', label: 'Stdio', icon: null),
              (value: 'http', label: 'HTTP', icon: null),
              (value: 'sse', label: 'SSE', icon: null),
            ],
          ),
          const SizedBox(height: 12),
          if (_transport == 'stdio') ...[
            TextField(
              controller: _commandController,
              decoration: const InputDecoration(
                labelText: '启动命令（如 npx / uvx / node）',
              ),
            ),
            const SizedBox(height: 10),
            TextField(
              controller: _argsController,
              decoration: const InputDecoration(labelText: '命令参数（空格分隔）'),
            ),
          ] else
            TextField(
              controller: _urlController,
              decoration: const InputDecoration(
                labelText: 'Endpoint URL（https://...）',
              ),
            ),
          const SizedBox(height: 14),
          Row(
            children: [
              Text(
                _transport == 'stdio' ? '环境变量（Env）' : '请求头（Headers）',
                style: DesktopType.caption,
              ),
              const Spacer(),
              DesktopButton(
                kind: DesktopButtonKind.ghost,
                height: 24,
                onPressed: () => setState(
                  () => _kvRows.add((
                    k: TextEditingController(),
                    v: TextEditingController(),
                  )),
                ),
                child: const Text('+ 添加行'),
              ),
            ],
          ),
          const SizedBox(height: 6),
          for (var i = 0; i < _kvRows.length; i++)
            Padding(
              padding: const EdgeInsets.only(bottom: 8),
              child: Row(
                children: [
                  Expanded(
                    child: TextField(
                      controller: _kvRows[i].k,
                      decoration: const InputDecoration(
                        isDense: true,
                        hintText: 'Key',
                      ),
                    ),
                  ),
                  const SizedBox(width: 6),
                  Expanded(
                    child: TextField(
                      controller: _kvRows[i].v,
                      decoration: const InputDecoration(
                        isDense: true,
                        hintText: 'Value',
                      ),
                    ),
                  ),
                  IconButton(
                    icon: const DesktopIcon(DesktopGlyph.close, size: 14),
                    onPressed: () => setState(() {
                      final removed = _kvRows.removeAt(i);
                      removed.k.dispose();
                      removed.v.dispose();
                    }),
                  ),
                ],
              ),
            ),
        ],
      ),
    );
  }
}

final class _DrawerShell extends StatelessWidget {
  const _DrawerShell({
    required this.width,
    required this.title,
    required this.onClose,
    required this.child,
    this.footer,
  });

  final double width;
  final String title;
  final VoidCallback onClose;
  final Widget child;
  final Widget? footer;

  @override
  Widget build(BuildContext context) {
    return DesktopSheetOverlay(
      onClose: onClose,
      child: DesktopSheetShell(
        width: width,
        onClose: onClose,
        header: Text(title, style: DesktopType.title),
        body: SingleChildScrollView(
          padding: const EdgeInsets.all(16),
          child: child,
        ),
        footer: footer,
      ),
    );
  }
}

Future<bool> _confirmDiscard(BuildContext context) async {
  final ok = await showDialog<bool>(
    context: context,
    builder: (ctx) {
      final tokens = RcodexDesktopTokens.of(ctx);
      return Dialog(
        backgroundColor: tokens.popover,
        shape: RoundedRectangleBorder(
          borderRadius: BorderRadius.circular(DesktopRadius.xl),
        ),
        child: ConstrainedBox(
          constraints: const BoxConstraints(maxWidth: 380),
          child: Padding(
            padding: const EdgeInsets.all(20),
            child: Column(
              mainAxisSize: MainAxisSize.min,
              crossAxisAlignment: CrossAxisAlignment.stretch,
              children: [
                Text(
                  '放弃未保存更改？',
                  style: DesktopType.title.copyWith(fontSize: 15),
                ),
                const SizedBox(height: 8),
                Text(
                  '当前表单仍有未保存内容，关闭后将丢失修改。',
                  style: DesktopType.caption.copyWith(
                    color: tokens.textSecondary,
                  ),
                ),
                const SizedBox(height: 16),
                Row(
                  mainAxisAlignment: MainAxisAlignment.end,
                  children: [
                    DesktopButton(
                      kind: DesktopButtonKind.ghost,
                      onPressed: () => Navigator.of(ctx).pop(false),
                      child: const Text('继续编辑'),
                    ),
                    const SizedBox(width: 8),
                    DesktopButton(
                      kind: DesktopButtonKind.danger,
                      onPressed: () => Navigator.of(ctx).pop(true),
                      child: const Text('放弃关闭'),
                    ),
                  ],
                ),
              ],
            ),
          ),
        ),
      );
    },
  );
  return ok == true;
}
