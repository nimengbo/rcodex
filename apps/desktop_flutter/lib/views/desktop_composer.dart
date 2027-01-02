import 'dart:async';
import 'dart:io';

import 'package:desktop_drop/desktop_drop.dart';
import 'package:file_picker/file_picker.dart';
import 'package:flutter/material.dart';
import 'package:flutter/services.dart';
import 'package:path/path.dart' as path;
import 'package:rcodex_protocol/models/message_quote_ref.dart';
import 'package:rcodex_protocol/models/session_attachment.dart';
import 'package:rcodex_ui_kit/rcodex_ui_kit.dart';
import 'package:url_launcher/url_launcher.dart';

import '../gateway/desktop_data.dart';
import 'desktop_clipboard_image.dart';
import 'desktop_conversation_support.dart';
import 'desktop_media_preview.dart';
import 'desktop_model_picker.dart';
import 'plugins/plugin_host_overlay.dart';
import 'shared/composer_url_parser.dart';
import 'shared/composer_url_strip.dart';
import 'shared/message_quote_widgets.dart';

enum DesktopPermissionMode {
  ask('询问授权', '执行高风险工具或写操作前先确认'),
  auto('自动推进', '常规工作区写入自动执行，越界操作再确认'),
  full('完全授权', '当前会话允许自动执行全部工具调用');

  const DesktopPermissionMode(this.label, this.description);

  final String label;
  final String description;
}

/// 起手台复用对话的输入、附件、IME 与发送状态，只替换布局。
typedef DraftComposerParts = ({
  Widget editor,
  Widget attach,
  Widget send,
  bool hasDraft,
  bool dragging,
  bool focused,
  bool sending,
});

/// 起手台已展示可操作的错误，不清空本地正文和附件。
final class DraftSubmitRejected implements Exception {
  const DraftSubmitRejected();
}

/// 桌面端聊天输入框（CR-05 / CR-06）：
/// - 附件缩略图条停靠于输入卡外部正上方（最多 5 个文件，总大小 <= 20 MB）；
/// - 接入真实 `DesktopModelPickerPopover`，移除硬编码模型清单；
/// - 识别文本 HTTP(S) 链接并展示 URL Chip；支持拖拽文件夹插入光标路径；
/// - 支持 3 段阈值上下文占用圆环 + 详情 Popover，以及 `/remember` / `/forget` 拦截钩子。
final class DesktopComposer extends StatefulWidget {
  const DesktopComposer({
    super.key,
    required this.onSend,
    this.draftBuilder,
    this.draftFocus,
    this.draftController,
    this.onDraftKey,
    this.canSubmit = true,
    this.data,
    this.running = false,
    this.hasDockedTray = false,
    this.dockedTray,
    this.showSessionControls = true,
    this.showModelPicker,
    this.showPermissionPicker,
    this.onInterrupt,
    this.onInterruptAndSend,
    this.provider = 'codex',
    this.providerConfigId,
    this.modelLabel = '默认模型',
    this.reasoningEffort = 'medium',
    this.serviceTier,
    this.lockedProvider,
    this.lockedProviderConfigId,
    this.onModelChanged,
    this.onModelValueChanged,
    this.permissionMode = DesktopPermissionMode.ask,
    this.onPermissionModeChanged,
    this.contextPercent = 0.0,
    this.contextTokensLabel,
    this.contextUsedTokens,
    this.contextWindowTokens,
    this.hintText = '写消息…',
    this.prefillText,
    this.prefillNonce = 0,
    this.initialDraft,
    this.onDraftChanged,
    this.onInterceptSubmit,
    this.headerBar,
    this.quote,
    this.onCancelQuote,
    this.reeditActive = false,
    this.reeditBusy = false,
    this.reeditError,
    this.onCancelReedit,
  });

  final Future<void> Function(
    String text,
    List<PendingSessionAttachmentModel> attachments,
  )
  onSend;
  final Widget Function(DraftComposerParts parts)? draftBuilder;
  final FocusNode? draftFocus;
  final TextEditingController? draftController;
  final FocusOnKeyEventCallback? onDraftKey;
  final bool canSubmit;
  final DesktopData? data;
  final bool running;
  final bool hasDockedTray;
  final Widget? dockedTray;
  final bool showSessionControls;
  final bool? showModelPicker;
  final bool? showPermissionPicker;
  final Future<void> Function()? onInterrupt;
  final Future<void> Function(
    String text,
    List<PendingSessionAttachmentModel> attachments,
  )?
  onInterruptAndSend;
  final String provider;
  final String? providerConfigId;
  final String modelLabel;
  final String reasoningEffort;
  final String? serviceTier;
  final String? lockedProvider;
  final String? lockedProviderConfigId;
  final void Function(String model, String effort)? onModelChanged;
  final ValueChanged<DesktopModelPickerValue>? onModelValueChanged;
  final DesktopPermissionMode permissionMode;
  final ValueChanged<DesktopPermissionMode>? onPermissionModeChanged;
  final double contextPercent;
  final String? contextTokensLabel;
  final int? contextUsedTokens;
  final int? contextWindowTokens;
  final String hintText;
  final String? prefillText;
  final int prefillNonce;
  final String? initialDraft;
  final ValueChanged<String>? onDraftChanged;
  final Future<bool> Function(String text)? onInterceptSubmit;
  final Widget? headerBar;
  final MessageQuoteRef? quote;
  final VoidCallback? onCancelQuote;
  final bool reeditActive;
  final bool reeditBusy;
  final String? reeditError;
  final VoidCallback? onCancelReedit;

  @override
  State<DesktopComposer> createState() => _DesktopComposerState();
}

final class _DesktopComposerState extends State<DesktopComposer> {
  static const _maxFiles = 5;
  static const _maxBytes = 20 * 1024 * 1024;
  static const _imageExtensions = {
    '.png',
    '.jpg',
    '.jpeg',
    '.gif',
    '.webp',
    '.bmp',
  };

  late final _input = widget.draftController ?? TextEditingController();
  late final _focus = widget.draftFocus ?? FocusNode();
  var _files = <PendingSessionAttachmentModel>[];
  var _urls = <String>[];
  var _dismissedUrls = <String>{};
  var _sending = false;
  var _checkingFiles = false;
  var _pastingImage = false;
  var _dragging = false, _focused = false;
  var _hasDraft = false;
  String? _notice;

  @override
  void initState() {
    super.initState();
    _input.addListener(_onTextChanged);
    if (_input.text.isNotEmpty) _onTextChanged();
    _focus.addListener(_onFocusChanged);
    HardwareKeyboard.instance.addHandler(_onHardwareKey);
    if (widget.prefillText?.trim().isNotEmpty ?? false) {
      _applyPrefill(widget.prefillText!);
    } else if (widget.initialDraft?.isNotEmpty ?? false) {
      _input.value = TextEditingValue(
        text: widget.initialDraft!,
        selection: TextSelection.collapsed(offset: widget.initialDraft!.length),
      );
      _onTextChanged();
    }
  }

  @override
  void didUpdateWidget(covariant DesktopComposer oldWidget) {
    super.didUpdateWidget(oldWidget);
    if (widget.prefillNonce != oldWidget.prefillNonce &&
        widget.prefillText != null) {
      _applyPrefill(widget.prefillText!);
    }
  }

  void _applyPrefill(String text) {
    _input.value = TextEditingValue(
      text: text,
      selection: TextSelection.collapsed(offset: text.length),
    );
    _focus.requestFocus();
  }

  void _onFocusChanged() {
    if (mounted && _focused != _focus.hasFocus) {
      setState(() => _focused = _focus.hasFocus);
    }
  }

  void _onTextChanged() {
    final text = _input.text;
    widget.onDraftChanged?.call(text);
    final nextDraft = text.trim().isNotEmpty || _files.isNotEmpty;
    final nextUrls = extractComposerUrls(text);
    final urlsChanged =
        nextUrls.length != _urls.length ||
        [
          for (var i = 0; i < nextUrls.length; i++) nextUrls[i] != _urls[i],
        ].any((changed) => changed);
    if ((nextDraft != _hasDraft || urlsChanged) && mounted) {
      setState(() {
        _hasDraft = nextDraft;
        _urls = nextUrls;
        if (urlsChanged) {
          _dismissedUrls.removeWhere((u) => !nextUrls.contains(u));
        }
      });
    }
  }

  bool _isImageFile(String filePath) =>
      _imageExtensions.contains(path.extension(filePath).toLowerCase());

  Future<List<PendingSessionAttachmentModel>> _checked(
    Iterable<String> paths,
  ) async {
    final files = <PendingSessionAttachmentModel>[];
    var total = 0;
    for (final candidate in paths.toSet()) {
      if (files.length >= _maxFiles ||
          await FileSystemEntity.type(candidate, followLinks: false) !=
              FileSystemEntityType.file) {
        throw const FileSystemException('unsupported attachment');
      }
      final bytes = await File(candidate).length();
      total += bytes;
      if (total > _maxBytes) throw const FileSystemException('too large');
      files.add(
        PendingSessionAttachmentModel(
          name: path.basename(candidate),
          path: candidate,
          size: bytes,
        ),
      );
    }
    return files;
  }

  Future<void> _handleDroppedPaths(Iterable<String> droppedPaths) async {
    final regularFiles = <String>[];
    final folderPaths = <String>[];
    for (final candidate in droppedPaths) {
      final type = await FileSystemEntity.type(candidate, followLinks: false);
      if (type == FileSystemEntityType.directory) {
        folderPaths.add(candidate);
      } else if (type == FileSystemEntityType.file) {
        regularFiles.add(candidate);
      }
    }
    if (!mounted || _sending) return;
    if (folderPaths.isNotEmpty) {
      _insertPathsAtCaret(folderPaths);
    }
    if (regularFiles.isNotEmpty) {
      await _add(regularFiles);
    }
  }

  void _insertPathsAtCaret(List<String> paths) {
    final formatted = paths.map((p) => p.contains(' ') ? '"$p"' : p).join(' ');
    final value = _input.value;
    final sel = value.selection.isValid
        ? value.selection
        : TextSelection.collapsed(offset: value.text.length);
    final before = value.text.substring(0, sel.start);
    final after = value.text.substring(sel.end);
    final needsLeadingSpace =
        before.isNotEmpty && !before.endsWith(' ') && !before.endsWith('\n');
    final needsTrailingSpace =
        after.isNotEmpty && !after.startsWith(' ') && !after.startsWith('\n');
    final inserted =
        '${needsLeadingSpace ? ' ' : ''}$formatted${needsTrailingSpace ? ' ' : ''}';
    final nextText = '$before$inserted$after';
    final nextCursor = before.length + inserted.length;
    _input.value = TextEditingValue(
      text: nextText,
      selection: TextSelection.collapsed(offset: nextCursor),
    );
    _focus.requestFocus();
  }

  Future<void> _add(Iterable<String> paths) async {
    if (_sending || _checkingFiles) return;
    final candidates = {..._files.map((file) => file.path), ...paths};
    if (candidates.length > _maxFiles) {
      setState(() => _notice = '最多添加 $_maxFiles 个文件，总大小不超过 20 MB。');
      return;
    }
    setState(() => _checkingFiles = true);
    try {
      final files = await _checked(candidates);
      if (mounted) {
        setState(() {
          _files = files;
          _hasDraft = _input.text.trim().isNotEmpty || files.isNotEmpty;
          _notice = null;
        });
      }
    } on FileSystemException {
      if (mounted) {
        setState(() => _notice = '请选择可读取的普通文件，最多 $_maxFiles 个，总大小不超过 20 MB。');
      }
    } finally {
      if (mounted) setState(() => _checkingFiles = false);
    }
  }

  Future<void> _pickFiles() async {
    try {
      final result = await FilePicker.platform.pickFiles(
        allowMultiple: true,
        withData: false,
      );
      if (mounted && result != null) {
        await _add(result.paths.whereType<String>());
      }
    } catch (_) {
      if (mounted) setState(() => _notice = '无法打开文件选择器。');
    }
  }

  Future<void> _tryPasteClipboardImage() async {
    if (_sending ||
        _checkingFiles ||
        _pastingImage ||
        _files.length >= _maxFiles) {
      return;
    }
    _pastingImage = true;
    final textBeforePaste = _input.text;
    final selectionBeforePaste = _input.selection;
    try {
      final targetPath = await tryExtractClipboardImagePath();
      if (!mounted || targetPath == null || _files.length >= _maxFiles) return;
      revertPastedFilenameIfNeeded(
        controller: _input,
        textBeforePaste: textBeforePaste,
        selectionBeforePaste: selectionBeforePaste,
        extractedImagePath: targetPath,
      );
      await _add([targetPath]);
    } finally {
      _pastingImage = false;
    }
  }

  bool _onHardwareKey(KeyEvent event) {
    if (_focus.hasFocus && isClipboardPasteShortcut(event)) {
      unawaited(_tryPasteClipboardImage());
    }
    return false;
  }

  Future<void> _send({bool interruptFirst = false}) async {
    final text = _input.text.trim();
    if (!widget.canSubmit ||
        _sending ||
        _checkingFiles ||
        (text.isEmpty && _files.isEmpty)) {
      return;
    }
    if (widget.onInterceptSubmit != null &&
        text.isNotEmpty &&
        _files.isEmpty &&
        !interruptFirst) {
      final intercepted = await widget.onInterceptSubmit!(text);
      if (intercepted) {
        if (mounted) {
          _input.clear();
          _focus.requestFocus();
        }
        return;
      }
    }
    setState(() {
      _sending = true;
      _notice = null;
    });
    try {
      final files = await _checked(_files.map((file) => file.path));
      if (!mounted) return;
      if (interruptFirst && widget.onInterruptAndSend != null) {
        await widget.onInterruptAndSend!(text, files);
      } else {
        await widget.onSend(text, files);
      }
      if (!mounted) return;
      _input.clear();
      setState(() {
        _files = [];
        _urls = const [];
        _dismissedUrls = <String>{};
        _hasDraft = false;
      });
      _focus.requestFocus();
    } on DraftSubmitRejected {
      if (mounted) _focus.requestFocus();
    } on FileSystemException {
      if (mounted) setState(() => _notice = '附件已变更，请移除后重新添加。');
    } catch (_) {
      if (mounted) setState(() => _notice = '未确认送达，请先刷新消息，再决定是否重试。');
    } finally {
      if (mounted) setState(() => _sending = false);
    }
  }

  KeyEventResult _onInputKey(FocusNode node, KeyEvent event) {
    final keyboard = HardwareKeyboard.instance;
    final composing = _input.value.composing;
    if (event is! KeyDownEvent) return KeyEventResult.ignored;
    if (!composing.isValid || composing.isCollapsed) {
      final result = widget.onDraftKey?.call(node, event);
      if (result == KeyEventResult.handled) return KeyEventResult.handled;
    }
    if (event.logicalKey == LogicalKeyboardKey.escape) {
      if (widget.quote != null && widget.onCancelQuote != null) {
        widget.onCancelQuote!();
        return KeyEventResult.handled;
      }
      if ((widget.reeditActive || widget.reeditError != null) &&
          !widget.reeditBusy &&
          widget.onCancelReedit != null) {
        widget.onCancelReedit!();
        return KeyEventResult.handled;
      }
      return KeyEventResult.ignored;
    }
    if (event.logicalKey != LogicalKeyboardKey.enter ||
        keyboard.isShiftPressed ||
        keyboard.isControlPressed ||
        keyboard.isMetaPressed ||
        keyboard.isAltPressed ||
        (composing.isValid && !composing.isCollapsed)) {
      return KeyEventResult.ignored;
    }
    _send();
    return KeyEventResult.handled;
  }

  @override
  void dispose() {
    HardwareKeyboard.instance.removeHandler(_onHardwareKey);
    _input.removeListener(_onTextChanged);
    _focus.removeListener(_onFocusChanged);
    if (widget.draftFocus == null) _focus.dispose();
    if (widget.draftController == null) _input.dispose();
    super.dispose();
  }

  @override
  Widget build(BuildContext context) {
    final tokens = RcodexDesktopTokens.of(context);

    final pickerValue = DesktopModelPickerValue(
      provider: widget.provider,
      providerConfigId: widget.providerConfigId,
      model: widget.modelLabel,
      reasoningEffort: widget.reasoningEffort,
      serviceTier: widget.serviceTier,
    );

    final draft = widget.draftBuilder;
    final editor = Column(
      mainAxisSize: MainAxisSize.min,
      crossAxisAlignment: CrossAxisAlignment.start,
      children: [
        ConstrainedBox(
          constraints: BoxConstraints(
            minHeight: draft == null ? 44 : 78,
            maxHeight: draft == null ? 144 : 210,
          ),
          child: Focus(
            onKeyEvent: _onInputKey,
            child: TextField(
              key: const ValueKey('message-input'),
              controller: _input,
              focusNode: _focus,
              readOnly: _sending,
              minLines: 1,
              maxLines: draft == null ? 6 : 9,
              maxLength: 16000,
              style: DesktopType.body.copyWith(
                fontSize: 14,
                height: draft == null ? 1.45 : 1.56,
              ),
              buildCounter:
                  (
                    _, {
                    required currentLength,
                    required isFocused,
                    maxLength,
                  }) => null,
              decoration: InputDecoration(
                isDense: true,
                filled: false,
                hintText: _dragging ? '松开以添加文件或插入目录路径' : widget.hintText,
                hintStyle: DesktopType.body.copyWith(
                  fontSize: 14,
                  height: draft == null ? 1.45 : 1.56,
                  color: tokens.textMuted,
                ),
                border: InputBorder.none,
                enabledBorder: InputBorder.none,
                focusedBorder: InputBorder.none,
                disabledBorder: InputBorder.none,
                contentPadding: draft != null
                    ? const EdgeInsets.fromLTRB(15, 13, 15, 6)
                    : const EdgeInsets.fromLTRB(16, 12, 16, 4),
              ),
            ),
          ),
        ),
        if (_urls.isNotEmpty)
          ComposerUrlStrip(
            urls: _urls,
            dismissedUrls: _dismissedUrls,
            onDismiss: (url) => setState(() {
              _dismissedUrls = {..._dismissedUrls, url};
            }),
            onOpenUrl: (uri) =>
                launchUrl(uri, mode: LaunchMode.externalApplication),
          ),
        if (_notice != null)
          Padding(
            padding: const EdgeInsets.all(4),
            child: Text(
              _notice!,
              style: DesktopType.caption.copyWith(
                color: tokens.semantic(DesktopTone.warning).foreground,
              ),
            ),
          ),
      ],
    );
    final attach = Tooltip(
      message: '添加附件 (最多 $_maxFiles 个)',
      child: InkWell(
        onTap: _sending || _checkingFiles ? null : _pickFiles,
        borderRadius: BorderRadius.circular(draft == null ? 6 : 12),
        child: SizedBox(
          width: 24,
          height: 24,
          child: Center(
            child: DesktopIcon(
              DesktopGlyph.paperclip,
              size: draft == null ? 12 : 14,
              color: tokens.textMuted,
            ),
          ),
        ),
      ),
    );
    final send = DesktopComposerActionCluster(
      busy: widget.running,
      hasDraft: _hasDraft,
      sending: _sending,
      canSend: widget.canSubmit && _hasDraft && !_checkingFiles,
      sendButtonKey: const ValueKey('send-button'),
      interruptButtonKey: const ValueKey('interrupt-send-button'),
      interruptLabel: '打断并发送',
      sendTooltip: widget.running && _hasDraft ? '中途引导发送' : '发送 (Enter)',
      stopTooltip: '停止执行',
      onStop: widget.onInterrupt,
      onInterruptAndSend: widget.onInterruptAndSend != null
          ? () => _send(interruptFirst: true)
          : null,
      onSend: () => _send(),
    );

    return DropTarget(
      onDragEntered: (_) {
        if (!_sending) setState(() => _dragging = true);
      },
      onDragExited: (_) => setState(() => _dragging = false),
      onDragDone: (details) {
        if (_sending) return;
        setState(() => _dragging = false);
        unawaited(_handleDroppedPaths(details.files.map((file) => file.path)));
      },
      child: Column(
        mainAxisSize: MainAxisSize.min,
        crossAxisAlignment: CrossAxisAlignment.stretch,
        children: [
          if (widget.headerBar != null)
            Padding(
              padding: const EdgeInsets.only(bottom: 6),
              child: widget.headerBar!,
            ),
          if (widget.reeditActive ||
              (widget.reeditError != null && widget.reeditError!.isNotEmpty))
            Padding(
              padding: const EdgeInsets.only(bottom: 6),
              child: MessageReeditBar(
                active: widget.reeditActive,
                busy: widget.reeditBusy,
                errorMessage: widget.reeditError,
                onCancel: () => widget.onCancelReedit?.call(),
              ),
            ),
          if (widget.quote != null)
            Padding(
              padding: const EdgeInsets.only(bottom: 6),
              child: MessageQuoteDraftBar(
                quote: widget.quote,
                onCancel: () => widget.onCancelQuote?.call(),
              ),
            ),
          if (_files.isNotEmpty)
            Padding(
              padding: const EdgeInsets.only(bottom: 8),
              child: Wrap(
                spacing: 8,
                runSpacing: 8,
                children: [
                  for (final file in _files)
                    DesktopPendingAttachmentTile(
                      name: file.name,
                      sizeBytes: file.size,
                      imageProvider: _isImageFile(file.path)
                          ? FileImage(File(file.path))
                          : null,
                      onPreview: _isImageFile(file.path)
                          ? () => DesktopImagePreviewDialog.show(
                              context,
                              title: file.name,
                              imageProvider: FileImage(File(file.path)),
                            )
                          : null,
                      onRemove: _sending || _checkingFiles
                          ? () {}
                          : () => setState(() {
                              _files = _files
                                  .where((item) => item.path != file.path)
                                  .toList();
                              _hasDraft =
                                  _input.text.trim().isNotEmpty ||
                                  _files.isNotEmpty;
                            }),
                    ),
                ],
              ),
            ),
          if (draft != null)
            draft((
              editor: editor,
              attach: attach,
              send: send,
              hasDraft: _hasDraft,
              sending: _sending,
              dragging: _dragging,
              focused: _focused,
            ))
          else
            DesktopComposerShell(
              busy: widget.running,
              focused: _focused,
              dragging: _dragging,
              dockJoined: widget.dockedTray == null && widget.hasDockedTray,
              child: Column(
                mainAxisSize: MainAxisSize.min,
                crossAxisAlignment: CrossAxisAlignment.stretch,
                children: [
                  if (widget.dockedTray != null) ...[
                    widget.dockedTray!,
                    Divider(
                      height: 1,
                      thickness: 1,
                      color: tokens.borderSubtle,
                    ),
                  ],
                  Column(
                    crossAxisAlignment: CrossAxisAlignment.start,
                    children: [
                      editor,
                      Padding(
                        padding: const EdgeInsets.fromLTRB(12, 0, 12, 10),
                        child: Row(
                          children: [
                            attach,
                            if (widget.showModelPicker ??
                                widget.showSessionControls) ...[
                              const SizedBox(width: 4),
                              DesktopModelPickerPopover(
                                data: widget.data,
                                value: pickerValue,
                                lockedProvider: widget.lockedProvider,
                                lockedProviderConfigId:
                                    widget.lockedProviderConfigId,
                                disabled:
                                    widget.onModelChanged == null &&
                                    widget.onModelValueChanged == null,
                                onChanged: (next) {
                                  widget.onModelValueChanged?.call(next);
                                  widget.onModelChanged?.call(
                                    next.model,
                                    next.reasoningEffort ??
                                        widget.reasoningEffort,
                                  );
                                },
                              ),
                            ],
                            if (widget.showPermissionPicker ??
                                widget.showSessionControls) ...[
                              const SizedBox(width: 4),
                              _PermissionPickerTrigger(
                                mode: widget.permissionMode,
                                onChanged: widget.onPermissionModeChanged,
                              ),
                            ],
                            const SizedBox(width: 4),
                            const PluginComposerToolbarTriggers(),
                            const Spacer(),
                            if (widget.showSessionControls &&
                                widget.contextPercent > 0) ...[
                              _ContextUsageRing(
                                percent: widget.contextPercent,
                                tooltip: widget.contextTokensLabel ?? '上下文占用',
                                usedTokens: widget.contextUsedTokens,
                                windowTokens: widget.contextWindowTokens,
                              ),
                              const SizedBox(width: 8),
                            ],
                            send,
                          ],
                        ),
                      ),
                    ],
                  ),
                ],
              ),
            ),
        ],
      ),
    );
  }
}

final class _PermissionPickerTrigger extends StatelessWidget {
  const _PermissionPickerTrigger({required this.mode, required this.onChanged});

  final DesktopPermissionMode mode;
  final ValueChanged<DesktopPermissionMode>? onChanged;

  @override
  Widget build(BuildContext context) {
    final tokens = RcodexDesktopTokens.of(context);
    return DesktopPopover(
      width: 256,
      targetAnchor: Alignment.topLeft,
      followerAnchor: Alignment.bottomLeft,
      offset: const Offset(0, -6),
      contentBuilder: (context, close) => Padding(
        padding: const EdgeInsets.all(8),
        child: Column(
          mainAxisSize: MainAxisSize.min,
          crossAxisAlignment: CrossAxisAlignment.stretch,
          children: [
            for (final candidate in DesktopPermissionMode.values)
              InkWell(
                onTap: () {
                  onChanged?.call(candidate);
                  close();
                },
                borderRadius: BorderRadius.circular(6),
                child: Padding(
                  padding: const EdgeInsets.symmetric(
                    horizontal: 8,
                    vertical: 7,
                  ),
                  child: Row(
                    crossAxisAlignment: CrossAxisAlignment.start,
                    children: [
                      Expanded(
                        child: Column(
                          crossAxisAlignment: CrossAxisAlignment.start,
                          children: [
                            Text(
                              candidate.label,
                              style: DesktopType.caption.copyWith(
                                fontWeight: FontWeight.w600,
                              ),
                            ),
                            Text(
                              candidate.description,
                              style: DesktopType.micro.copyWith(
                                color: tokens.textMuted,
                              ),
                            ),
                          ],
                        ),
                      ),
                      if (candidate == mode)
                        DesktopIcon(
                          DesktopGlyph.check,
                          size: 13,
                          color: tokens.brandDot,
                        ),
                    ],
                  ),
                ),
              ),
          ],
        ),
      ),
      triggerBuilder: (context, toggle, _) => DesktopButton(
        height: 26,
        padding: const EdgeInsets.symmetric(horizontal: 8),
        onPressed: onChanged == null ? null : toggle,
        child: Row(
          mainAxisSize: MainAxisSize.min,
          children: [
            const DesktopIcon(DesktopGlyph.shieldCheck, size: 13),
            const SizedBox(width: 5),
            Text(mode.label, style: DesktopType.caption),
          ],
        ),
      ),
    );
  }
}

final class _ContextUsageRing extends StatelessWidget {
  const _ContextUsageRing({
    required this.percent,
    required this.tooltip,
    this.usedTokens,
    this.windowTokens,
  });

  final double percent;
  final String tooltip;
  final int? usedTokens;
  final int? windowTokens;

  @override
  Widget build(BuildContext context) {
    final tokens = RcodexDesktopTokens.of(context);
    final clamped = percent.clamp(0.0, 1.0);
    final pctInt = (clamped * 100).round();
    final color = clamped > 0.90
        ? tokens.semantic(DesktopTone.danger).foreground
        : clamped > 0.70
        ? tokens.semantic(DesktopTone.warning).foreground
        : tokens.brandDot;

    return DesktopPopover(
      width: 224,
      targetAnchor: Alignment.topRight,
      followerAnchor: Alignment.bottomRight,
      offset: const Offset(0, -8),
      contentBuilder: (context, _) => Padding(
        padding: const EdgeInsets.all(12),
        child: Column(
          mainAxisSize: MainAxisSize.min,
          crossAxisAlignment: CrossAxisAlignment.start,
          children: [
            Row(
              children: [
                Text(
                  '上下文窗口占用',
                  style: DesktopType.caption.copyWith(
                    fontWeight: FontWeight.w600,
                  ),
                ),
                const Spacer(),
                Text(
                  '$pctInt%',
                  style: DesktopType.caption.copyWith(
                    color: color,
                    fontWeight: FontWeight.w600,
                  ),
                ),
              ],
            ),
            const SizedBox(height: 6),
            ClipRRect(
              borderRadius: BorderRadius.circular(999),
              child: LinearProgressIndicator(
                value: clamped,
                minHeight: 5,
                backgroundColor: tokens.muted,
                valueColor: AlwaysStoppedAnimation(color),
              ),
            ),
            const SizedBox(height: 8),
            Text(
              usedTokens != null && windowTokens != null
                  ? '已使用 ${formatCompactTokenCount(usedTokens!)} / ${formatCompactTokenCount(windowTokens!)} tokens'
                  : tooltip,
              style: DesktopType.micro.copyWith(color: tokens.textMuted),
            ),
          ],
        ),
      ),
      triggerBuilder: (context, toggle, _) => Tooltip(
        message: '$tooltip ($pctInt%)',
        child: InkWell(
          onTap: toggle,
          borderRadius: BorderRadius.circular(999),
          child: Padding(
            padding: const EdgeInsets.all(2),
            child: SizedBox(
              width: 20,
              height: 20,
              child: DesktopSpinner(
                size: 20,
                value: clamped,
                trackColor: tokens.muted,
                color: color,
              ),
            ),
          ),
        ),
      ),
    );
  }
}
