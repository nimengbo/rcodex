import 'dart:async';

import 'package:flutter/material.dart';
import 'package:rcodex_protocol/models/remote_session.dart';
import 'package:rcodex_protocol/models/runtime_model_catalog.dart';
import 'package:rcodex_protocol/models/session_attachment.dart';
import 'package:rcodex_protocol/models/session_type.dart';
import 'package:rcodex_ui_kit/rcodex_ui_kit.dart';

import '../../gateway/desktop_data.dart';
import '../desktop_avatar_resolver.dart';
import '../desktop_composer.dart';
import '../desktop_model_picker.dart';
import '../launcher/unified_launcher_model.dart';
import 'session_cold_start_guide.dart';
import 'session_draft_art.dart';
import 'session_draft_popover.dart';
import 'session_draft_workspace.dart';
import 'session_first_turn.dart';

part 'session_draft_controls.dart';

/// 仅侧栏「发起需求」提供额外的承接对象。会话页仍只使用模型选择器。
typedef DraftLauncher = ({
  LauncherDraft draft,
  TextEditingController input,
  FocusNode focus,
  FocusOnKeyEventCallback onKey,
  Widget? mentions,
  VoidCallback insertMention,
  Widget? label,
  Widget Function(VoidCallback close, Widget models) panel,
  bool ready,
  int busyCount,
  ValueChanged<LauncherDraft> update,
  Future<void> Function(String, List<PendingSessionAttachmentModel>) send,
});

class SessionCreateDraft extends StatefulWidget {
  const SessionCreateDraft({
    super.key,
    required this.data,
    required this.active,
    required this.recentWorkspaces,
    required this.onCreated,
    this.initialWorkspace,
    this.onStartEditing,
    this.launcher,
    this.onOpenProviders,
    this.onBack,
  });
  final DesktopData data;
  final DraftLauncher? launcher;
  final bool active;
  final List<String> recentWorkspaces;
  final String? initialWorkspace;
  final ValueChanged<RemoteSessionModel> onCreated;
  final VoidCallback? onOpenProviders, onBack, onStartEditing;

  @override
  State<SessionCreateDraft> createState() => _SessionCreateDraftState();
}

class _SessionCreateDraftState extends State<SessionCreateDraft> {
  late final _focus = widget.launcher?.focus ?? FocusNode();
  final _directory = OverlayPortalController();
  late String _workspace = widget.initialWorkspace?.trim() ?? '';
  late SessionType _type =
      widget.launcher?.draft.sessionKind == LauncherSessionKind.assistant
      ? SessionType.assistant
      : SessionType.development;
  late DesktopPermissionMode _preferred = widget.launcher == null
      ? DesktopPermissionMode.auto
      : DesktopPermissionMode.ask;
  RuntimeModelCatalogModel? _catalog;
  DesktopModelPickerValue? _model;
  SessionFirstTurn? _attempt;
  String? _error, _stage, _sample;
  int _nonce = 0;
  bool _missing = false;
  bool _loadFailed = false;

  LauncherMode get _mode => widget.launcher?.draft.mode ?? LauncherMode.direct;
  bool get _direct => _mode == LauncherMode.direct;
  bool get _development => _type == SessionType.development;
  bool get _cold =>
      _direct && _catalog != null && !_catalog!.providers.any((p) => p.enabled);
  List<RuntimeModelProviderModel> get _providers => [
    for (final p in _catalog?.providers ?? const <RuntimeModelProviderModel>[])
      if (p.enabled && p.capabilities.supportsSessionType(_type.wireValue)) p,
  ];
  RuntimeModelProviderModel? get _source => _providers
      .where(
        (p) =>
            p.provider == _model?.provider &&
            p.providerConfigId == _model?.providerConfigId,
      )
      .firstOrNull;
  List<DesktopPermissionMode> get _permissions {
    final source = _source;
    if (!_development || source == null) return [];
    return DesktopPermissionMode.values
        .where((m) => source.capabilities.supportsPermissionMode(m.name))
        .toList();
  }

  DesktopPermissionMode? get _permission =>
      _permissions.contains(_preferred) ? _preferred : _permissions.firstOrNull;

  @override
  void initState() {
    super.initState();
    _load();
    _greet();
    _refocus();
  }

  void _refocus() {
    WidgetsBinding.instance.addPostFrameCallback((_) {
      if (mounted && widget.active) _focus.requestFocus();
    });
  }

  @override
  void didUpdateWidget(SessionCreateDraft old) {
    super.didUpdateWidget(old);
    if (!old.active && widget.active) {
      _refocus();
      if (_cold || _loadFailed) _load();
    }
    if (old.active && !widget.active) _focus.unfocus();
    if (old.launcher?.draft.mode != _mode && widget.launcher != null) {
      _resetAttempt();
    }
    if (widget.launcher == null &&
        widget.initialWorkspace != old.initialWorkspace &&
        _stage == null) {
      _resetAttempt();
      _workspace = widget.initialWorkspace?.trim() ?? '';
      _type = SessionType.development;
      _calibrate();
    }
  }

  Future<void> _greet() async {
    final data = widget.data;
    try {
      await DesktopAccountProfileCache.fetch(data.api, data.endpoint);
    } catch (_) {
      // 资料不可用时保留无称呼问候。
    }
  }

  Future<void> _load() async {
    try {
      final catalog = await DesktopModelCatalogCache.fetch(
        widget.data,
        force: true,
      );
      if (!mounted) return;
      setState(() {
        _catalog = catalog;
        _loadFailed = false;
        _error = null;
        _calibrate();
      });
    } catch (_) {
      if (mounted) {
        setState(() {
          _loadFailed = true;
          if (_direct) _error = '无法加载模型目录。';
        });
      }
    }
  }

  void _calibrate() {
    if (_source != null) return;
    final p = _providers.firstOrNull;
    if (p == null) {
      _model = null;
      return;
    }
    // 与 Console 一致，未手选强度时交给模型源决定，不能隐式发送第一档。
    _model = DesktopModelPickerValue(
      provider: p.provider,
      providerConfigId: p.providerConfigId,
      model: p.defaultModel ?? p.models.firstOrNull?.id ?? '',
    );
  }

  void _update(VoidCallback change) {
    if (mounted && _stage == null) setState(change);
  }

  void _resetAttempt() {
    _attempt?.dispose();
    _attempt = null;
    _missing = false;
    _error = null;
  }

  void _changeType(SessionType type) {
    if (_stage != null) return;
    setState(() {
      _resetAttempt();
      _type = type;
      _calibrate();
    });
    final launcher = widget.launcher;
    launcher?.update(
      launcher.draft.copyWith(
        sessionKind: _development
            ? LauncherSessionKind.development
            : LauncherSessionKind.assistant,
      ),
    );
  }

  @override
  void dispose() {
    _attempt?.dispose();
    if (widget.launcher == null) _focus.dispose();
    super.dispose();
  }

  Future<void> _submit(
    String prompt,
    List<PendingSessionAttachmentModel> files,
  ) async {
    final model = _model;
    if (_stage != null) throw const DraftSubmitRejected();
    if (!_direct) {
      final launcher = widget.launcher!;
      if (!launcher.ready) throw const DraftSubmitRejected();
      final target = _mode == LauncherMode.taskbot ? '智能体' : '协作群';
      setState(() {
        _error = null;
        _stage = files.isEmpty ? '正在发送至$target…' : '正在上传附件…';
      });
      try {
        await launcher.send(prompt, files);
      } catch (_) {
        if (mounted) setState(() => _error = '发送至$target失败，草稿已保留，请重试。');
        throw const DraftSubmitRejected();
      } finally {
        if (mounted) setState(() => _stage = null);
      }
      return;
    }
    if (model == null || (_development && _workspace.isEmpty)) {
      setState(() {
        _missing = model != null && _development && _workspace.isEmpty;
        _error = _missing
            ? '研发会话需要选择工作区目录，或切换为「日常助手」。'
            : _loadFailed
            ? '无法加载模型目录。'
            : _catalog == null
            ? '正在加载模型目录…'
            : _cold
            ? '请先启用至少一个模型源，再启动会话。'
            : '当前会话类型暂无可用模型源，请先在模型配置中启用。';
      });
      throw const DraftSubmitRejected();
    }
    _error = null;
    _missing = false;
    final attempt = _attempt ??= SessionFirstTurn(widget.data);
    try {
      final session = await attempt.submit(
        prompt: prompt,
        files: files,
        type: _type,
        workspace: _development ? _workspace : null,
        model: model,
        permission: _permission?.name,
        progress: (stage) {
          if (mounted) setState(() => _stage = stage);
        },
      );
      if (mounted) widget.onCreated(session);
    } catch (_) {
      if (mounted) {
        setState(() {
          _error = switch (_stage) {
            '正在上传附件…' => '附件上传失败，草稿和附件已保留，请重试。',
            '正在发送首条消息…' => '未确认首条消息送达，重试时将先核对会话状态。',
            _ => '启动会话失败，请检查模型和工作目录后重试。',
          };
        });
      }
      throw const DraftSubmitRejected();
    } finally {
      if (mounted) setState(() => _stage = null);
    }
  }

  @override
  Widget build(BuildContext context) {
    final t = RcodexDesktopTokens.of(context);
    final small = MediaQuery.sizeOf(context).width < 768;
    final inset = small ? 12.0 : 20.0;
    return ColoredBox(
      color: t.surfaceL0,
      child: Stack(
        fit: StackFit.expand,
        children: [
          const SessionDraftBackdrop(),
          Column(
            children: [
              if (small && widget.onBack != null)
                Align(
                  alignment: Alignment.centerLeft,
                  child: DesktopButton(
                    onPressed: widget.onBack,
                    child: const Text('← 发起需求'),
                  ),
                ),
              Expanded(
                child: _cold && widget.onOpenProviders != null
                    ? Center(
                        child: ConstrainedBox(
                          constraints: const BoxConstraints(maxWidth: 540),
                          child: SessionColdStartGuide(
                            onConfigureModels: widget.onOpenProviders!,
                          ),
                        ),
                      )
                    : LayoutBuilder(
                        builder: (context, box) => SingleChildScrollView(
                          primary: false,
                          child: ConstrainedBox(
                            constraints: BoxConstraints(
                              minHeight: box.maxHeight,
                            ),
                            child: Padding(
                              padding: EdgeInsets.fromLTRB(
                                small ? 20 : 32,
                                box.maxHeight < 200 ? 44 : 16,
                                small ? 20 : 32,
                                box.maxHeight < 200 ? 20 : 0,
                              ),
                              child: Align(
                                alignment: const Alignment(0, -5 / 49),
                                child: ValueListenableBuilder(
                                  valueListenable:
                                      DesktopAccountProfileCache.revision,
                                  builder: (context, _, _) => SessionDraftHero(
                                    DesktopAccountProfileCache.peek(
                                          widget.data.endpoint,
                                        )?.displayName.trim() ??
                                        '',
                                  ),
                                ),
                              ),
                            ),
                          ),
                        ),
                      ),
              ),
              Padding(
                padding: EdgeInsets.fromLTRB(inset, 0, inset, small ? 12 : 18),
                child: ConstrainedBox(
                  constraints: BoxConstraints(
                    maxWidth: 720,
                    maxHeight: MediaQuery.sizeOf(context).height * .68,
                  ),
                  child: SingleChildScrollView(
                    primary: false,
                    reverse: true,
                    clipBehavior: Clip.hardEdge,
                    child: DesktopComposer(
                      data: widget.data,
                      draftFocus: _focus,
                      prefillText: _sample,
                      prefillNonce: _nonce,
                      onSend: _submit,
                      draftController: widget.launcher?.input,
                      onDraftKey: widget.launcher?.onKey,
                      canSubmit: widget.launcher?.ready ?? true,
                      hintText: switch (_mode) {
                        LauncherMode.taskbot => '给该智能体下达任务或粘贴附件，Enter 发送…',
                        LauncherMode.botgroup =>
                          '向协作群发布需求，输入 @ 可指定成员，Enter 发送…',
                        LauncherMode.direct =>
                          _development
                              ? '描述任务或粘贴图片，Enter 启动会话…'
                              : '输入问题或粘贴附件，Enter 开始对话…',
                      },
                      draftBuilder: (parts) {
                        // 空列表也能直接输入。首个文字或附件落下后保留独立草稿标签。
                        if (parts.hasDraft && widget.onStartEditing != null) {
                          WidgetsBinding.instance.addPostFrameCallback((_) {
                            if (mounted) {
                              widget.onStartEditing?.call();
                            }
                          });
                        }
                        return _buildCockpit(context, parts);
                      },
                    ),
                  ),
                ),
              ),
            ],
          ),
        ],
      ),
    );
  }
}
