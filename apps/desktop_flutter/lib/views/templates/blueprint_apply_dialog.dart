/// 1:1 复刻 Console「组建团队」应用蓝图向导弹窗（TPL-P0-6 / TPL-P0-7）。
library;

import 'dart:async';
import 'dart:math' as math;

import 'package:file_picker/file_picker.dart';
import 'package:flutter/material.dart';
import 'package:rcodex_protocol/models/runtime_model_catalog.dart';
import 'package:rcodex_protocol/models/template_library.dart';
import 'package:rcodex_ui_kit/rcodex_ui_kit.dart';

import '../../gateway/desktop_data.dart';
import '../desktop_avatar_resolver.dart';
import '../desktop_model_picker.dart';
import '../desktop_view_parts.dart';
import 'template_cards_and_detail.dart';

Future<ApplyOrgBlueprintResultModel?> showBlueprintApplyDialog(
  BuildContext context, {
  required DesktopData data,
  required OrgBlueprintSummaryModel blueprint,
  OrgBlueprintDetailResponse? initialDetail,
}) => showDialog<ApplyOrgBlueprintResultModel>(
  context: context,
  barrierDismissible: false,
  builder: (ctx) => _BlueprintApplyDialog(
    data: data,
    blueprint: blueprint,
    initialDetail: initialDetail,
  ),
);

final class _BlueprintApplyDialog extends StatefulWidget {
  const _BlueprintApplyDialog({
    required this.data,
    required this.blueprint,
    this.initialDetail,
  });

  final DesktopData data;
  final OrgBlueprintSummaryModel blueprint;
  final OrgBlueprintDetailResponse? initialDetail;

  @override
  State<_BlueprintApplyDialog> createState() => _BlueprintApplyDialogState();
}

final class _BlueprintApplyDialogState extends State<_BlueprintApplyDialog> {
  late final TextEditingController _groupNameController = TextEditingController(
    text: widget.blueprint.name,
  );
  late final TextEditingController _workspaceController =
      TextEditingController();

  String _worktreeMode = 'isolated';
  bool _reuseExistingBots = true;
  bool _advancedOpen = false;
  bool _loadingDetail = false;
  bool _applying = false;
  String _error = '';

  OrgBlueprintDetailResponse? _detail;
  RuntimeModelCatalogModel? _catalog;
  DesktopModelPickerValue _defaultModel = const DesktopModelPickerValue(
    provider: '',
    model: '',
  );
  List<String> _recentWorkspaces = const [];
  Set<String> _installedSkillIds = const {};

  final Set<String> _enabledMembers = <String>{};
  final Map<String, bool> _memberReuseModes = <String, bool>{};
  final Map<String, DesktopModelPickerValue> _memberModels =
      <String, DesktopModelPickerValue>{};

  @override
  void initState() {
    super.initState();
    _worktreeMode = widget.blueprint.defaultWorktreeMode;
    final initial = widget.initialDetail;
    if (initial != null && initial.blueprint.id == widget.blueprint.id) {
      _applyLoadedDetail(initial);
    } else {
      _loadingDetail = true;
      unawaited(_loadDetail());
    }
    unawaited(_loadCatalogAndContext());
  }

  @override
  void dispose() {
    _groupNameController.dispose();
    _workspaceController.dispose();
    super.dispose();
  }

  void _applyLoadedDetail(OrgBlueprintDetailResponse res) {
    _detail = res;
    _worktreeMode = res.blueprint.defaultWorktreeMode;
    _enabledMembers
      ..clear()
      ..addAll(res.blueprint.members.map((m) => m.memberKey));
    _memberReuseModes.clear();
    for (final m in res.blueprint.members) {
      _memberReuseModes[m.memberKey] =
          res.reusableBots.containsKey(m.memberKey) && _reuseExistingBots;
    }
    _loadingDetail = false;
  }

  Future<void> _loadDetail() async {
    try {
      final res = await desktopSharedApi(
        widget.data,
      ).fetchTemplateBlueprintDetail(widget.data.endpoint, widget.blueprint.id);
      if (!mounted) return;
      setState(() => _applyLoadedDetail(res));
    } catch (err) {
      if (!mounted) return;
      setState(() {
        _error = '$err';
        _loadingDetail = false;
      });
    }
  }

  Future<void> _loadCatalogAndContext() async {
    final api = desktopSharedApi(widget.data);
    try {
      final catalogFuture = DesktopModelCatalogCache.fetch(widget.data);
      final skillsFuture = api
          .fetchSkillCenterSkills(widget.data.endpoint)
          .then((r) {
            final out = <String>{};
            for (final item in r.items) {
              final id = item.id.trim().toLowerCase();
              final name = item.name.trim().toLowerCase();
              if (id.isNotEmpty) out.add(id);
              if (name.isNotEmpty) out.add(name);
            }
            return out;
          })
          .catchError((_) => <String>{});
      final dirsFuture = widget.data
          .directory(DesktopSection.groups)
          .then(
            (page) => page.entries
                .map((e) => e.workspace?.trim() ?? '')
                .where((w) => w.isNotEmpty)
                .toSet()
                .take(5)
                .toList(growable: false),
          )
          .catchError((_) => const <String>[]);

      final results = await Future.wait([
        catalogFuture,
        skillsFuture,
        dirsFuture,
      ]);
      if (!mounted) return;
      final catalog = results[0] as RuntimeModelCatalogModel;
      final skills = results[1] as Set<String>;
      final recent = results[2] as List<String>;
      final enabled = catalog.providers
          .where((p) => p.enabled)
          .toList(growable: false);
      setState(() {
        _catalog = catalog;
        _installedSkillIds = skills;
        _recentWorkspaces = recent;
        if (_defaultModel.provider.isEmpty &&
            _defaultModel.model.isEmpty &&
            enabled.isNotEmpty) {
          final first = enabled.first;
          final firstDefault = (first.defaultModel ?? '').trim();
          _defaultModel = DesktopModelPickerValue(
            provider: first.provider,
            providerConfigId: first.providerConfigId,
            model: firstDefault.isNotEmpty
                ? firstDefault
                : (first.models.firstOrNull?.id ?? ''),
          );
        }
      });
    } catch (_) {
      // 允许在无目录历史时保持降级可用
    }
  }

  Future<void> _pickWorkspaceFolder() async {
    final directory = await FilePicker.platform.getDirectoryPath();
    if (!mounted || directory == null || directory.trim().isEmpty) return;
    setState(() => _workspaceController.text = directory.trim());
  }

  void _setGlobalReuseMode(bool reuse) {
    final reusable = _detail?.reusableBots ?? const {};
    setState(() {
      _reuseExistingBots = reuse;
      for (final m in _detail?.blueprint.members ?? const []) {
        _memberReuseModes[m.memberKey] =
            reuse && reusable.containsKey(m.memberKey);
      }
    });
  }

  BlueprintModelSelectionInput? _toSelection(DesktopModelPickerValue? value) {
    if (value == null) return null;
    final p = value.provider.trim();
    final cid = value.providerConfigId?.trim();
    final m = value.model.trim();
    if (p.isEmpty && (cid == null || cid.isEmpty) && m.isEmpty) return null;
    return BlueprintModelSelectionInput(
      provider: p.isEmpty ? 'openai' : p,
      providerConfigId: (cid == null || cid.isEmpty) ? null : cid,
      model: m.isEmpty ? null : m,
      reasoningEffort: (value.reasoningEffort?.trim().isNotEmpty == true)
          ? value.reasoningEffort!.trim()
          : null,
    );
  }

  Future<void> _apply() async {
    final groupName = _groupNameController.text.trim();
    if (groupName.isEmpty || _enabledMembers.isEmpty || _applying) return;

    setState(() {
      _applying = true;
      _error = '';
    });

    try {
      final bp = _detail?.blueprint;
      final reusable = _detail?.reusableBots ?? const {};
      final members = bp?.members ?? const [];
      final trimmedWs = _workspaceController.text.trim();

      final res = await desktopSharedApi(widget.data).applyTemplateBlueprint(
        widget.data.endpoint,
        widget.blueprint.id,
        ApplyOrgBlueprintRequest(
          groupName: groupName,
          description: bp?.description ?? widget.blueprint.description,
          workspacePath: trimmedWs.isEmpty ? null : trimmedWs,
          worktreeMode: trimmedWs.isEmpty ? null : _worktreeMode,
          reuseExistingStrategy: _reuseExistingBots ? 'reuse' : 'create_new',
          defaultModelSelection: _toSelection(_defaultModel),
          selectedMembers: [
            for (final m in members)
              () {
                final included = _enabledMembers.contains(m.memberKey);
                final canReuse =
                    (_memberReuseModes[m.memberKey] ?? false) &&
                    reusable.containsKey(m.memberKey);
                return ApplyOrgBlueprintSelectedMember(
                  memberKey: m.memberKey,
                  enabled: included,
                  reuseBotId: canReuse ? reusable[m.memberKey]!.botId : null,
                  modelSelection: canReuse
                      ? null
                      : _toSelection(_memberModels[m.memberKey]),
                );
              }(),
          ],
        ),
      );
      if (!mounted) return;
      Navigator.of(context).pop(res);
    } catch (err) {
      if (!mounted) return;
      setState(() {
        _error = err.toString().replaceFirst('Exception: ', '');
        _applying = false;
      });
    }
  }

  @override
  Widget build(BuildContext context) {
    final tokens = RcodexDesktopTokens.of(context);
    final bp = _detail?.blueprint;
    final members = bp?.members ?? const <OrgBlueprintMemberSpecModel>[];
    final reusable = _detail?.reusableBots ?? const {};
    final enabledProviders = (_catalog?.providers ?? const [])
        .where((p) => p.enabled)
        .toList(growable: false);

    var createCount = 0;
    var reuseCount = 0;
    final missingSkillNames = <String>[];
    final seenMissing = <String>{};
    for (final m in members) {
      if (!_enabledMembers.contains(m.memberKey)) continue;
      final isReuse =
          (_memberReuseModes[m.memberKey] ?? false) &&
          reusable.containsKey(m.memberKey);
      if (isReuse) {
        reuseCount++;
      } else {
        createCount++;
      }
      if (_installedSkillIds.isNotEmpty) {
        for (final skill in m.recommendedSkills) {
          final norm = skill.trim().toLowerCase();
          if (norm.isNotEmpty &&
              !_installedSkillIds.contains(norm) &&
              seenMissing.add(skill)) {
            missingSkillNames.add(skill);
          }
        }
      }
    }

    final requiresWs = bp?.requiresWorkspace ?? widget.blueprint.requiresWorkspace;
    final guidelines = bp?.orchestration.guidelines.trim() ?? '';
    final canSubmit =
        !_loadingDetail &&
        !_applying &&
        _groupNameController.text.trim().isNotEmpty &&
        _enabledMembers.isNotEmpty;

    final dialogWidth = math.min(672.0, MediaQuery.sizeOf(context).width - 48);

    return Dialog(
      backgroundColor: tokens.popover,
      shape: RoundedRectangleBorder(
        borderRadius: BorderRadius.circular(DesktopRadius.xl),
      ),
      child: SizedBox(
        width: dialogWidth,
        child: ConstrainedBox(
          constraints: const BoxConstraints(maxHeight: 740),
          child: ClipRRect(
          borderRadius: BorderRadius.circular(DesktopRadius.xl),
          child: Column(
            mainAxisSize: MainAxisSize.min,
            crossAxisAlignment: CrossAxisAlignment.stretch,
            children: [
              // 顶部栏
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
                    Container(
                      width: 32,
                      height: 32,
                      alignment: Alignment.center,
                      decoration: BoxDecoration(
                        color: tokens.primary.withValues(alpha: 0.10),
                        borderRadius: BorderRadius.circular(DesktopRadius.md),
                      ),
                      child: DesktopIcon(
                        DesktopGlyph.group,
                        size: 16,
                        color: tokens.primary,
                      ),
                    ),
                    const SizedBox(width: 10),
                    Expanded(
                      child: Text(
                        '组建团队：${bp?.name ?? widget.blueprint.name}',
                        maxLines: 1,
                        overflow: TextOverflow.ellipsis,
                        style: DesktopType.title.copyWith(
                          fontSize: 15,
                          fontWeight: FontWeight.w600,
                        ),
                      ),
                    ),
                    DesktopButton(
                      kind: DesktopButtonKind.ghost,
                      height: 28,
                      onPressed: _applying
                          ? null
                          : () => Navigator.of(context).pop(),
                      child: const DesktopIcon(DesktopGlyph.close, size: 15),
                    ),
                  ],
                ),
              ),

              // 滚动主体
              Flexible(
                child: _loadingDetail
                    ? const Padding(
                        padding: EdgeInsets.all(40),
                        child: Center(child: DesktopSpinner()),
                      )
                    : SingleChildScrollView(
                        padding: const EdgeInsets.all(20),
                        child: Column(
                          crossAxisAlignment: CrossAxisAlignment.stretch,
                          children: [
                            if (_catalog != null &&
                                enabledProviders.isEmpty) ...[
                              _buildNoProviderWarning(tokens),
                              const SizedBox(height: 14),
                            ],

                            // 首排 2 列网格：群名称 + 默认模型
                            LayoutBuilder(
                              builder: (context, constraints) {
                                final wide = constraints.maxWidth >= 480;
                                final nameField = DesktopFormField(
                                  label: '群名称',
                                  required: true,
                                  child: DesktopTextInput(
                                    controller: _groupNameController,
                                    hintText: '输入协作群名称',
                                    onChanged: (_) => setState(() {}),
                                  ),
                                );
                                final modelField = DesktopFormField(
                                  label: '默认模型',
                                  child: _DefaultModelFieldCard(
                                    data: widget.data,
                                    value: _defaultModel,
                                    onChanged: (v) =>
                                        setState(() => _defaultModel = v),
                                  ),
                                );
                                if (!wide) {
                                  return Column(
                                    crossAxisAlignment:
                                        CrossAxisAlignment.stretch,
                                    children: [
                                      nameField,
                                      const SizedBox(height: 12),
                                      modelField,
                                    ],
                                  );
                                }
                                return Row(
                                  crossAxisAlignment: CrossAxisAlignment.start,
                                  children: [
                                    Expanded(child: nameField),
                                    const SizedBox(width: 14),
                                    Expanded(child: modelField),
                                  ],
                                );
                              },
                            ),
                            const SizedBox(height: 14),

                            // 工作目录
                            Row(
                              children: [
                                Text(
                                  '工作目录',
                                  style: DesktopType.caption.copyWith(
                                    fontSize: 12,
                                    fontWeight: FontWeight.w500,
                                    color: tokens.textPrimary,
                                  ),
                                ),
                                const Spacer(),
                                DesktopBadge(
                                  requiresWs ? '推荐绑定' : '可选',
                                  outlined: true,
                                ),
                              ],
                            ),
                            const SizedBox(height: 6),
                            Row(
                              children: [
                                Expanded(
                                  child: DesktopTextInput(
                                    controller: _workspaceController,
                                    hintText: requiresWs
                                        ? '选择关联的代码或项目目录（留空也可创建后补充）'
                                        : '留空为无目录协作；如需读写项目文件可选择目录',
                                    onChanged: (_) => setState(() {}),
                                  ),
                                ),
                                const SizedBox(width: 8),
                                DesktopButton(
                                  kind: DesktopButtonKind.secondary,
                                  height: 32,
                                  onPressed: _pickWorkspaceFolder,
                                  child: Row(
                                    mainAxisSize: MainAxisSize.min,
                                    children: [
                                      DesktopIcon(
                                        DesktopGlyph.folderOpen,
                                        size: 13,
                                        color: tokens.textPrimary,
                                      ),
                                      const SizedBox(width: 5),
                                      const Text('浏览'),
                                    ],
                                  ),
                                ),
                              ],
                            ),
                            if (_recentWorkspaces.isNotEmpty) ...[
                              const SizedBox(height: 6),
                              Wrap(
                                spacing: 6,
                                runSpacing: 4,
                                children: [
                                  for (final ws in _recentWorkspaces)
                                    InkWell(
                                      onTap: () => setState(
                                        () => _workspaceController.text = ws,
                                      ),
                                      borderRadius: BorderRadius.circular(
                                        DesktopRadius.pill,
                                      ),
                                      child: Container(
                                        constraints: const BoxConstraints(
                                          maxWidth: 220,
                                        ),
                                        padding: const EdgeInsets.symmetric(
                                          horizontal: 8,
                                          vertical: 2,
                                        ),
                                        decoration: BoxDecoration(
                                          color: tokens.muted.withValues(
                                            alpha: 0.45,
                                          ),
                                          borderRadius: BorderRadius.circular(
                                            DesktopRadius.pill,
                                          ),
                                          border: Border.all(
                                            color: tokens.drawerHairline,
                                          ),
                                        ),
                                        child: Text(
                                          ws,
                                          maxLines: 1,
                                          overflow: TextOverflow.ellipsis,
                                          style: DesktopType.code.copyWith(
                                            fontSize: 10.5,
                                            color: tokens.textMuted,
                                          ),
                                        ),
                                      ),
                                    ),
                                ],
                              ),
                            ],
                            if (requiresWs &&
                                _workspaceController.text.trim().isEmpty) ...[
                              const SizedBox(height: 5),
                              Text(
                                '该专家团队适合在项目目录内协同作业，暂不选择也可创建后再设置',
                                style: DesktopType.caption.copyWith(
                                  fontSize: 11,
                                  color: tokens.textMuted,
                                ),
                              ),
                            ],
                            const SizedBox(height: 16),

                            // 参与成员列表
                            Wrap(
                              spacing: 8,
                              runSpacing: 6,
                              alignment: WrapAlignment.spaceBetween,
                              crossAxisAlignment: WrapCrossAlignment.center,
                              children: [
                                Text(
                                  '参与成员（已选 ${_enabledMembers.length}/${members.length}）',
                                  style: DesktopType.caption.copyWith(
                                    fontWeight: FontWeight.w600,
                                    color: tokens.textPrimary,
                                  ),
                                ),
                                if (reusable.isNotEmpty)
                                  DesktopSegmentedControl<bool>(
                                    height: 26,
                                    value: _reuseExistingBots,
                                    onChanged: _setGlobalReuseMode,
                                    options: const [
                                      (
                                        value: true,
                                        label: '复用已有成员（推荐）',
                                        icon: null,
                                      ),
                                      (
                                        value: false,
                                        label: '全部新建副本',
                                        icon: null,
                                      ),
                                    ],
                                  ),
                              ],
                            ),
                            const SizedBox(height: 8),
                            for (final m in members)
                              _buildMemberRow(
                                tokens,
                                blueprintId: bp?.id ?? widget.blueprint.id,
                                member: m,
                                candidate: reusable[m.memberKey],
                              ),

                            if (missingSkillNames.isNotEmpty) ...[
                              const SizedBox(height: 6),
                              Container(
                                padding: const EdgeInsets.symmetric(
                                  horizontal: 12,
                                  vertical: 9,
                                ),
                                decoration: BoxDecoration(
                                  color: tokens.muted.withValues(alpha: 0.35),
                                  borderRadius: BorderRadius.circular(
                                    DesktopRadius.lg,
                                  ),
                                  border: Border.all(
                                    color: tokens.drawerHairline,
                                  ),
                                ),
                                child: Row(
                                  crossAxisAlignment: CrossAxisAlignment.start,
                                  children: [
                                    DesktopIcon(
                                      DesktopGlyph.alertCircle,
                                      size: 14,
                                      color: tokens
                                          .semantic(DesktopTone.info)
                                          .foreground,
                                    ),
                                    const SizedBox(width: 8),
                                    Expanded(
                                      child: Text(
                                        '有 ${missingSkillNames.length} 个推荐技能（${missingSkillNames.take(3).join('、')}${missingSkillNames.length > 3 ? '…' : ''}）当前未安装，不影响先组建协作群，后续可在技能中心补装。',
                                        style: DesktopType.caption.copyWith(
                                          fontSize: 11.5,
                                          color: tokens.textMuted,
                                        ),
                                      ),
                                    ),
                                  ],
                                ),
                              ),
                            ],

                            const SizedBox(height: 12),
                            // 默认折叠的协作规约与高级设置
                            InkWell(
                              onTap: () => setState(
                                () => _advancedOpen = !_advancedOpen,
                              ),
                              borderRadius: BorderRadius.circular(
                                DesktopRadius.md,
                              ),
                              child: Container(
                                padding: const EdgeInsets.symmetric(
                                  horizontal: 12,
                                  vertical: 8,
                                ),
                                decoration: BoxDecoration(
                                  color: tokens.muted.withValues(alpha: 0.2),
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
                                      child: Text(
                                        '协作规约与高级设置',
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
                                      size: 14,
                                      color: tokens.textMuted,
                                    ),
                                  ],
                                ),
                              ),
                            ),
                            if (_advancedOpen) ...[
                              const SizedBox(height: 8),
                              _buildAdvancedSection(
                                tokens,
                                members: members,
                                reusable: reusable,
                                guidelines: guidelines,
                              ),
                            ],

                            if (_error.isNotEmpty) ...[
                              const SizedBox(height: 12),
                              Container(
                                padding: const EdgeInsets.symmetric(
                                  horizontal: 12,
                                  vertical: 8,
                                ),
                                decoration: BoxDecoration(
                                  color: tokens
                                      .semantic(DesktopTone.danger)
                                      .soft,
                                  borderRadius: BorderRadius.circular(
                                    DesktopRadius.md,
                                  ),
                                  border: Border.all(
                                    color: tokens
                                        .semantic(DesktopTone.danger)
                                        .border,
                                  ),
                                ),
                                child: Text(
                                  _error,
                                  style: DesktopType.caption.copyWith(
                                    color: tokens
                                        .semantic(DesktopTone.danger)
                                        .foreground,
                                  ),
                                ),
                              ),
                            ],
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
                  children: [
                    Text(
                      _loadingDetail
                          ? ''
                          : '新建 $createCount 位 · 复用 $reuseCount 位',
                      style: DesktopType.caption.copyWith(
                        fontFeatures: DesktopType.figures,
                        color: tokens.textMuted,
                      ),
                    ),
                    const Spacer(),
                    DesktopButton(
                      kind: DesktopButtonKind.secondary,
                      height: 30,
                      onPressed: _applying
                          ? null
                          : () => Navigator.of(context).pop(),
                      child: const Text('取消'),
                    ),
                    const SizedBox(width: 8),
                    DesktopButton(
                      kind: DesktopButtonKind.primary,
                      height: 30,
                      onPressed: canSubmit ? _apply : null,
                      child: _applying
                          ? Row(
                              mainAxisSize: MainAxisSize.min,
                              children: [
                                DesktopSpinner(
                                  size: 12,
                                  color: tokens.onPrimary,
                                ),
                                const SizedBox(width: 6),
                                const Text('组建中…'),
                              ],
                            )
                          : const Text('一键组建'),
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

  Widget _buildNoProviderWarning(RcodexDesktopTokens tokens) {
    final warning = tokens.semantic(DesktopTone.warning);
    return Container(
      padding: const EdgeInsets.symmetric(horizontal: 12, vertical: 9),
      decoration: BoxDecoration(
        color: warning.soft,
        borderRadius: BorderRadius.circular(DesktopRadius.lg),
        border: Border.all(color: warning.border),
      ),
      child: Row(
        children: [
          DesktopIcon(
            DesktopGlyph.alertTriangle,
            size: 14,
            color: warning.foreground,
          ),
          const SizedBox(width: 8),
          Expanded(
            child: Text(
              '还没有可用的模型源，请先完成模型配置后再组建协作群',
              style: DesktopType.caption.copyWith(color: warning.foreground),
            ),
          ),
        ],
      ),
    );
  }

  Widget _buildMemberRow(
    RcodexDesktopTokens tokens, {
    required String blueprintId,
    required OrgBlueprintMemberSpecModel member,
    required ReusableBotCandidateModel? candidate,
  }) {
    final included = _enabledMembers.contains(member.memberKey);
    final isReuse =
        (_memberReuseModes[member.memberKey] ?? false) && candidate != null;
    final onlyOneLeft = included && _enabledMembers.length <= 1;

    return Container(
      margin: const EdgeInsets.only(bottom: 6),
      padding: const EdgeInsets.symmetric(horizontal: 12, vertical: 8),
      decoration: BoxDecoration(
        color: included ? tokens.card : tokens.muted.withValues(alpha: 0.3),
        borderRadius: BorderRadius.circular(DesktopRadius.lg),
      ),
      child: Opacity(
        opacity: included ? 1 : 0.6,
        child: Row(
          children: [
            Checkbox(
              value: included,
              onChanged: onlyOneLeft
                  ? null
                  : (checked) => setState(() {
                      if (checked == true) {
                        _enabledMembers.add(member.memberKey);
                      } else {
                        _enabledMembers.remove(member.memberKey);
                      }
                    }),
            ),
            const SizedBox(width: 4),
            DesktopBotAvatar(
              seed: isReuse ? candidate.botId : '$blueprintId:${member.memberKey}',
              avatar: toDesktopAvatarConfig(
                isReuse ? candidate.avatar : member.avatar,
                widget.data.endpoint,
              ),
              imageHeaders: buildDesktopAvatarHeaders(widget.data.endpoint),
              customDimension: 28,
              customRadius: 8,
              preferStatic: true,
            ),
            const SizedBox(width: 10),
            Expanded(
              child: Column(
                crossAxisAlignment: CrossAxisAlignment.start,
                children: [
                  Wrap(
                    spacing: 6,
                    runSpacing: 2,
                    crossAxisAlignment: WrapCrossAlignment.center,
                    children: [
                      Text(
                        isReuse ? candidate.name : member.name,
                        style: DesktopType.caption.copyWith(
                          fontWeight: FontWeight.w500,
                          color: tokens.textPrimary,
                        ),
                      ),
                      Text(
                        '@${member.handle}',
                        style: DesktopType.code.copyWith(
                          fontSize: 11,
                          color: tokens.textMuted,
                        ),
                      ),
                      TemplateRoleBadge(
                        roleKind: member.isLead
                            ? 'lead'
                            : (member.canWriteFiles ? 'dev' : 'specialist'),
                      ),
                    ],
                  ),
                  if (member.focus.trim().isNotEmpty) ...[
                    const SizedBox(height: 2),
                    Text(
                      member.focus,
                      maxLines: 1,
                      overflow: TextOverflow.ellipsis,
                      style: DesktopType.caption.copyWith(
                        fontSize: 11,
                        color: tokens.textMuted,
                      ),
                    ),
                  ],
                ],
              ),
            ),
            if (included && candidate != null) ...[
              const SizedBox(width: 8),
              InkWell(
                onTap: () => setState(
                  () => _memberReuseModes[member.memberKey] = !isReuse,
                ),
                borderRadius: BorderRadius.circular(DesktopRadius.pill),
                child: DesktopBadge(
                  isReuse ? '✓ 复用已有' : '新建副本',
                  tone: isReuse ? DesktopTone.success : DesktopTone.neutral,
                  outlined: !isReuse,
                ),
              ),
            ],
          ],
        ),
      ),
    );
  }

  Widget _buildAdvancedSection(
    RcodexDesktopTokens tokens, {
    required List<OrgBlueprintMemberSpecModel> members,
    required Map<String, ReusableBotCandidateModel> reusable,
    required String guidelines,
  }) {
    final newMembers = [
      for (final m in members)
        if (_enabledMembers.contains(m.memberKey) &&
            !((_memberReuseModes[m.memberKey] ?? false) &&
                reusable.containsKey(m.memberKey)))
          m,
    ];
    return Container(
      padding: const EdgeInsets.all(14),
      decoration: BoxDecoration(
        color: tokens.card,
        borderRadius: BorderRadius.circular(DesktopRadius.lg),
      ),
      child: Column(
        crossAxisAlignment: CrossAxisAlignment.stretch,
        children: [
          Wrap(
            spacing: 12,
            runSpacing: 8,
            alignment: WrapAlignment.spaceBetween,
            crossAxisAlignment: WrapCrossAlignment.center,
            children: [
              Text(
                '工作区隔离方式',
                style: DesktopType.caption.copyWith(
                  fontWeight: FontWeight.w500,
                  color: tokens.textPrimary,
                ),
              ),
              DesktopSegmentedControl<String>(
                height: 28,
                value: _worktreeMode,
                onChanged: (v) => setState(() => _worktreeMode = v),
                options: const [
                  (value: 'isolated', label: '独立工作副本', icon: null),
                  (value: 'direct', label: '共享当前目录', icon: null),
                ],
              ),
            ],
          ),
          if (guidelines.isNotEmpty) ...[
            const SizedBox(height: 12),
            DesktopFormField(
              label: '群协作规约（建群后可在群设置微调）',
              child: Container(
                padding: const EdgeInsets.all(10),
                decoration: BoxDecoration(
                  color: tokens.muted.withValues(alpha: 0.3),
                  borderRadius: BorderRadius.circular(DesktopRadius.md),
                ),
                child: Text(
                  guidelines,
                  style: DesktopType.caption.copyWith(
                    color: tokens.textMuted,
                    height: 1.5,
                  ),
                ),
              ),
            ),
          ],
          if (newMembers.isNotEmpty) ...[
            const SizedBox(height: 12),
            Text(
              '按成员覆盖模型（可选）',
              style: DesktopType.caption.copyWith(
                fontWeight: FontWeight.w500,
                color: tokens.textPrimary,
              ),
            ),
            const SizedBox(height: 6),
            for (final m in newMembers)
              Container(
                margin: const EdgeInsets.only(bottom: 6),
                padding: const EdgeInsets.symmetric(
                  horizontal: 10,
                  vertical: 6,
                ),
                decoration: BoxDecoration(
                  borderRadius: BorderRadius.circular(DesktopRadius.md),
                ),
                child: Row(
                  children: [
                    Expanded(
                      child: Wrap(
                        spacing: 4,
                        children: [
                          Text(
                            m.name,
                            style: DesktopType.caption.copyWith(
                              color: tokens.textPrimary,
                            ),
                          ),
                          Text(
                            '@${m.handle}',
                            style: DesktopType.code.copyWith(
                              fontSize: 11,
                              color: tokens.textMuted,
                            ),
                          ),
                        ],
                      ),
                    ),
                    DesktopModelPickerPopover(
                      data: widget.data,
                      value:
                          _memberModels[m.memberKey] ?? _defaultModel,
                      showServiceTier: false,
                      onChanged: (next) => setState(
                        () => _memberModels[m.memberKey] = next,
                      ),
                    ),
                  ],
                ),
              ),
          ],
        ],
      ),
    );
  }
}

final class _DefaultModelFieldCard extends StatelessWidget {
  const _DefaultModelFieldCard({
    required this.data,
    required this.value,
    required this.onChanged,
  });

  final DesktopData data;
  final DesktopModelPickerValue value;
  final ValueChanged<DesktopModelPickerValue> onChanged;

  @override
  Widget build(BuildContext context) {
    final tokens = RcodexDesktopTokens.of(context);
    return Container(
      height: 32,
      padding: const EdgeInsets.symmetric(horizontal: 6),
      decoration: BoxDecoration(
        color: tokens.dark
            ? tokens.muted.withValues(alpha: 0.35)
            : tokens.card,
        borderRadius: BorderRadius.circular(DesktopRadius.md),
      ),
      child: Row(
        children: [
          Expanded(
            child: SingleChildScrollView(
              scrollDirection: Axis.horizontal,
              child: DesktopModelPickerPopover(
                data: data,
                value: value,
                openUpward: false,
                showServiceTier: false,
                onChanged: onChanged,
              ),
            ),
          ),
          if (value.provider.trim().isNotEmpty) ...[
            const SizedBox(width: 4),
            DesktopBadge(value.provider, outlined: true),
          ],
        ],
      ),
    );
  }
}
