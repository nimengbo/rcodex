/// 协作群输入栏：`@` 提及补全浮层、中途追加预告条、附件条与打断/发送控制（BG-06）。
library;

import 'dart:async';
import 'dart:io';
import 'dart:math' as math;

import 'package:desktop_drop/desktop_drop.dart';
import 'package:file_picker/file_picker.dart';
import 'package:flutter/material.dart';
import 'package:flutter/services.dart';
import 'package:path/path.dart' as path;
import 'package:rcodex_protocol/models/auth_config.dart';
import 'package:rcodex_protocol/models/botgroup.dart';
import 'package:rcodex_protocol/models/message_quote_ref.dart';
import 'package:rcodex_protocol/models/session_attachment.dart';
import 'package:rcodex_ui_kit/rcodex_ui_kit.dart';

import '../desktop_clipboard_image.dart';
import '../shared/composer_url_parser.dart';
import '../shared/composer_url_strip.dart';
import '../shared/message_quote_widgets.dart';
import 'botgroup_mention_matcher.dart';
import 'botgroup_delegation_model.dart';
import 'botgroup_ui_helpers.dart';

part 'botgroup_mention_popover.dart';

const _maxGroupAttachments = 5;
const _maxGroupAttachmentBytes = 20 * 1024 * 1024;

({List<String> handles, Set<String> botIds, bool all}) extractGroupMentions(
  String text,
  List<BotGroupMemberModel> members,
) {
  final matcher = buildBotGroupMentionMatcher([
    for (final member in members)
      BotGroupMentionTarget(
        botId: member.botId,
        name: member.displayName,
        handle: member.handle,
      ),
  ]);
  final handles = <String>{};
  final ids = <String>{};
  for (final match in findMentionMatchesInText(text, matcher)) {
    if (isAllMentionToken(match.token)) {
      handles.add('all');
      continue;
    }
    final member = resolveGroupMemberByToken(match.token, members);
    if (member == null) continue;
    ids.add(member.botId);
    handles.add(
      member.handle.trim().isEmpty ? member.botId : member.handle.trim(),
    );
  }
  return (handles: handles.toList(), botIds: ids, all: handles.contains('all'));
}

final class DesktopBotGroupComposer extends StatefulWidget {
  const DesktopBotGroupComposer({
    super.key,
    required this.controller,
    required this.focusNode,
    required this.members,
    required this.liveActivities,
    required this.endpoint,
    required this.enabled,
    required this.sending,
    required this.onSend,
    required this.onInterruptAll,
    this.initialAttachments = const [],
    this.onRestoreDraftFromFailure,
    this.headerBar,
    this.quote,
    this.onCancelQuote,
    this.reeditActive = false,
    this.reeditBusy = false,
    this.reeditError,
    this.onCancelReedit,
  });

  final TextEditingController controller;
  final List<PendingSessionAttachmentModel> initialAttachments;
  final FocusNode focusNode;
  final List<BotGroupMemberModel> members;
  final List<BotGroupLiveActivityModel> liveActivities;
  final AuthConfig endpoint;
  final bool enabled;
  final bool sending;
  final Future<bool> Function({
    required String content,
    required List<PendingSessionAttachmentModel> attachments,
    required bool preferQueue,
    required bool forceInterrupt,
  })
  onSend;
  final VoidCallback onInterruptAll;
  final VoidCallback? onRestoreDraftFromFailure;
  final Widget? headerBar;
  final MessageQuoteRef? quote;
  final VoidCallback? onCancelQuote;
  final bool reeditActive;
  final bool reeditBusy;
  final String? reeditError;
  final VoidCallback? onCancelReedit;

  @override
  State<DesktopBotGroupComposer> createState() =>
      _DesktopBotGroupComposerState();
}

class _DesktopBotGroupComposerState extends State<DesktopBotGroupComposer> {
  final _attachments = <PendingSessionAttachmentModel>[];
  final _composerLayerLink = LayerLink();
  final _mentionPortal = OverlayPortalController();
  final _mentionScroll = ScrollController();
  Offset? _lastPointer;
  bool _keyboardNavigation = false;
  static const _rowHeight = 32.0;
  bool _preferQueueInsteadOfSteer = false;
  int _mentionHighlightIndex = 0;
  String? _mentionQuery;
  bool _focused = false;
  bool _submitting = false;
  bool _pastingImage = false;
  String? _submitNotice;
  String _lastObservedText = '';
  List<String> _urls = const [];
  Set<String> _dismissedUrls = {};

  @override
  void initState() {
    super.initState();
    _attachments.addAll(widget.initialAttachments);
    _focused = widget.focusNode.hasFocus;
    _lastObservedText = widget.controller.text;
    widget.controller.addListener(_onTextOrCaretChanged);
    widget.focusNode.addListener(_onFocusChanged);
    HardwareKeyboard.instance.addHandler(_onHardwareKey);
  }

  @override
  void didUpdateWidget(covariant DesktopBotGroupComposer oldWidget) {
    super.didUpdateWidget(oldWidget);
    if (oldWidget.controller != widget.controller) {
      oldWidget.controller.removeListener(_onTextOrCaretChanged);
      _lastObservedText = widget.controller.text;
      widget.controller.addListener(_onTextOrCaretChanged);
    }
    if (oldWidget.focusNode != widget.focusNode) {
      oldWidget.focusNode.removeListener(_onFocusChanged);
      _focused = widget.focusNode.hasFocus;
      widget.focusNode.addListener(_onFocusChanged);
    }
  }

  @override
  void dispose() {
    _mentionScroll.dispose();
    HardwareKeyboard.instance.removeHandler(_onHardwareKey);
    widget.controller.removeListener(_onTextOrCaretChanged);
    widget.focusNode.removeListener(_onFocusChanged);
    super.dispose();
  }

  bool _onHardwareKey(KeyEvent event) {
    if (widget.focusNode.hasFocus && isClipboardPasteShortcut(event)) {
      unawaited(_tryPasteClipboardImage());
    }
    return false;
  }

  Future<void> _tryPasteClipboardImage() async {
    if (!widget.enabled ||
        widget.sending ||
        _submitting ||
        _pastingImage ||
        _attachments.length >= _maxGroupAttachments) {
      return;
    }
    _pastingImage = true;
    final textBeforePaste = widget.controller.text;
    final selectionBeforePaste = widget.controller.selection;
    try {
      final targetPath = await tryExtractClipboardImagePath();
      if (!mounted ||
          targetPath == null ||
          _attachments.length >= _maxGroupAttachments) {
        return;
      }
      final file = File(targetPath);
      if (!file.existsSync()) return;
      final size = file.lengthSync();
      if (size <= 0 || size > _maxGroupAttachmentBytes) return;
      revertPastedFilenameIfNeeded(
        controller: widget.controller,
        textBeforePaste: textBeforePaste,
        selectionBeforePaste: selectionBeforePaste,
        extractedImagePath: targetPath,
      );
      if (_attachments.any((item) => item.path == targetPath)) return;
      setState(() {
        _attachments.add(
          PendingSessionAttachmentModel(
            name: path.basename(targetPath),
            path: targetPath,
            size: size,
          ),
        );
      });
    } finally {
      _pastingImage = false;
    }
  }

  void _onFocusChanged() {
    if (mounted && _focused != widget.focusNode.hasFocus) {
      setState(() => _focused = widget.focusNode.hasFocus);
    }
  }

  void _onTextOrCaretChanged() {
    final text = widget.controller.text;
    final textChanged = text != _lastObservedText;
    _lastObservedText = text;
    final caret = widget.controller.selection.isValid
        ? widget.controller.selection.baseOffset
        : text.length;
    final trigger = extractMentionTriggerAtCaret(text, caret);
    final nextQuery = trigger?.query;
    // 仅当文本实际变化时清除错误提示，避免仅移动光标/选区误清提示。
    final shouldClearNotice =
        _submitNotice != null && textChanged && text.isNotEmpty;
    final nextUrls = textChanged ? extractComposerUrls(text) : _urls;
    final urlsChanged =
        textChanged &&
        (nextUrls.length != _urls.length ||
            [
              for (var i = 0; i < nextUrls.length; i++) nextUrls[i] != _urls[i],
            ].any((c) => c));
    if (nextQuery != _mentionQuery || shouldClearNotice || urlsChanged) {
      setState(() {
        if (urlsChanged) {
          _urls = nextUrls;
          _dismissedUrls.removeWhere((u) => !nextUrls.contains(u));
        }
        _mentionQuery = nextQuery;
        _keyboardNavigation = false;
        _mentionHighlightIndex = 0;
        if (_mentionScroll.hasClients) _mentionScroll.jumpTo(0);
        if (shouldClearNotice) {
          _submitNotice = null;
        }
      });
    } else if (mounted) {
      setState(() {});
    }
  }

  void _highlight(int index) => setState(() => _mentionHighlightIndex = index);
  void _moveHighlight(int delta, int count) {
    _keyboardNavigation = true;
    setState(
      () => _mentionHighlightIndex = (_mentionHighlightIndex + delta) % count,
    );
    if (!_mentionScroll.hasClients) return;
    final position = _mentionScroll.position;
    final top = _mentionHighlightIndex * _rowHeight;
    final bottom = top + _rowHeight + 8;
    if (top < position.pixels) {
      _mentionScroll.jumpTo(top);
    } else if (bottom > position.pixels + position.viewportDimension) {
      _mentionScroll.jumpTo(bottom - position.viewportDimension);
    }
  }

  List<_MentionCandidate> _filteredCandidates() {
    final q = (_mentionQuery ?? '').trim().toLowerCase();
    final activeByBot = {for (final a in widget.liveActivities) a.botId: a};
    final list = <_MentionCandidate>[];

    for (final member in widget.members) {
      final roleText = formatBotGroupMemberRole(
        isLead: member.isLead,
        canWriteFiles: member.canWriteFiles,
      );
      final hay =
          '${member.displayName} ${member.handle} $roleText ${member.focus}'
              .toLowerCase();
      if (q.isEmpty || hay.contains(q)) {
        list.add(
          _MentionCandidate.member(
            member: member,
            busy: activeByBot.containsKey(member.botId),
          ),
        );
      }
    }
    if (q.isEmpty || '全体成员 所有人 all 广播通知 通知群内全部成员协作'.contains(q)) {
      list.add(const _MentionCandidate.all());
    }
    return list;
  }

  void _applyCandidate(_MentionCandidate candidate) {
    final text = widget.controller.text;
    final caret = widget.controller.selection.isValid
        ? widget.controller.selection.baseOffset
        : text.length;
    final result = applyMentionSelectionAtCaret(
      text,
      caret,
      candidate.insertLabel,
    );
    widget.controller.value = TextEditingValue(
      text: result.nextDraft,
      selection: TextSelection.collapsed(offset: result.nextCaret),
    );
    setState(() => _mentionQuery = null);
    widget.focusNode.requestFocus();
  }

  bool _dragging = false, _readingDrop = false;
  Future<void> _drop(DropDoneDetails details) async {
    setState(() => _dragging = false);
    if (!widget.enabled || widget.sending || _submitting || _readingDrop) {
      return;
    }
    setState(() => _readingDrop = true);
    final accepted = <PendingSessionAttachmentModel>[];
    for (final file in details.files.take(_maxGroupAttachments)) {
      try {
        final stat = await File(file.path).stat();
        if (stat.type != FileSystemEntityType.file ||
            stat.size > _maxGroupAttachmentBytes) {
          continue;
        }
        accepted.add(
          PendingSessionAttachmentModel(
            name: path.basename(file.path),
            path: file.path,
            size: stat.size,
          ),
        );
      } on FileSystemException {
        continue;
      }
    }
    if (!mounted) return;
    setState(() {
      _readingDrop = false;
      final added = accepted
          .take(_maxGroupAttachments - _attachments.length)
          .toList();
      _attachments.addAll(added);
      if (added.length < details.files.length) {
        _submitNotice = '部分文件未添加，请检查文件是否可读、单个不超过 20 MB，合计不超过 5 个。';
      }
    });
  }

  Future<void> _pickFiles() async {
    if (_attachments.length >= _maxGroupAttachments) return;
    final picked = await FilePicker.platform.pickFiles(allowMultiple: true);
    if (picked == null || !mounted) return;
    setState(() {
      for (final file in picked.files) {
        if (_attachments.length >= _maxGroupAttachments) break;
        final filePath = file.path;
        if (filePath == null ||
            filePath.isEmpty ||
            file.size > _maxGroupAttachmentBytes) {
          continue;
        }
        _attachments.add(
          PendingSessionAttachmentModel(
            name: file.name,
            path: filePath,
            size: file.size,
          ),
        );
      }
    });
  }

  Future<void> _submit({bool forceInterrupt = false}) async {
    final text = widget.controller.text.trim();
    final isBusy = widget.sending || _submitting || _readingDrop;
    if ((text.isEmpty && _attachments.isEmpty) || !widget.enabled || isBusy) {
      return;
    }
    final rawDraft = widget.controller.text;
    final sentFiles = List<PendingSessionAttachmentModel>.from(_attachments);
    final prevPreferQueue = _preferQueueInsteadOfSteer;

    // 触发发送后立即清空输入框与附件并上锁，避免“发送中”loading 出现时文字仍滞留或重复提交。
    _lastObservedText = '';
    widget.controller.clear();
    setState(() {
      _submitting = true;
      _submitNotice = null;
      _attachments.clear();
      _mentionQuery = null;
      _preferQueueInsteadOfSteer = false;
    });

    var ok = false;
    try {
      ok = await widget.onSend(
        content: text,
        attachments: sentFiles,
        preferQueue: prevPreferQueue,
        forceInterrupt: forceInterrupt,
      );
    } catch (_) {
      ok = false;
    } finally {
      if (mounted) {
        setState(() => _submitting = false);
      }
    }

    if (!ok && mounted) {
      // 统一用 hasNewDraft（文本或附件任一非空）控制成套回填，避免附件混串或覆盖新草稿。
      final hasNewDraft =
          widget.controller.text.trim().isNotEmpty || _attachments.isNotEmpty;
      if (!hasNewDraft) {
        _lastObservedText = rawDraft;
        if (rawDraft.trim().isNotEmpty) {
          widget.controller.value = TextEditingValue(
            text: rawDraft,
            selection: TextSelection.collapsed(offset: rawDraft.length),
          );
        }
        setState(() {
          if (sentFiles.isNotEmpty) {
            _attachments.addAll(sentFiles);
          }
          _preferQueueInsteadOfSteer = prevPreferQueue;
          _submitNotice = '发送失败，已恢复原内容，请检查后重试。';
        });
        widget.onRestoreDraftFromFailure?.call();
      } else {
        setState(() {
          _submitNotice = '上一条消息发送失败，可在消息流中点击重试。';
        });
      }
      widget.focusNode.requestFocus();
    }
  }

  void _syncPortalVisibility(bool show) {
    WidgetsBinding.instance.addPostFrameCallback((_) {
      if (!mounted) return;
      if (show && !_mentionPortal.isShowing) {
        _mentionPortal.show();
      } else if (!show && _mentionPortal.isShowing) {
        _mentionPortal.hide();
      }
    });
  }

  @override
  Widget build(BuildContext context) {
    final tokens = RcodexDesktopTokens.of(context);
    final candidates = _mentionQuery != null
        ? _filteredCandidates()
        : const <_MentionCandidate>[];
    _syncPortalVisibility(_focused && candidates.isNotEmpty);
    final busyMentioned = _findBusyMentionedMembers();
    final isGroupBusy = widget.liveActivities.isNotEmpty;
    final isBusy = widget.sending || _submitting || _readingDrop;
    final hasDraft =
        widget.controller.text.trim().isNotEmpty || _attachments.isNotEmpty;
    final hasBusyMention = busyMentioned.isNotEmpty;

    return Center(
      child: ConstrainedBox(
        constraints: const BoxConstraints(maxWidth: 760),
        child: Padding(
          padding: const EdgeInsets.fromLTRB(20, 4, 20, 16),
          child: Column(
            mainAxisSize: MainAxisSize.min,
            crossAxisAlignment: CrossAxisAlignment.stretch,
            children: [
              if (_submitNotice != null)
                Padding(
                  padding: const EdgeInsets.only(bottom: 8),
                  child: Container(
                    padding: const EdgeInsets.symmetric(
                      horizontal: 12,
                      vertical: 8,
                    ),
                    decoration: BoxDecoration(
                      color: tokens.semantic(DesktopTone.danger).soft,
                      borderRadius: BorderRadius.circular(DesktopRadius.lg),
                    ),
                    child: Row(
                      children: [
                        DesktopIcon(
                          DesktopGlyph.alertCircle,
                          size: 15,
                          color: tokens.semantic(DesktopTone.danger).foreground,
                        ),
                        const SizedBox(width: 8),
                        Expanded(
                          child: Text(
                            _submitNotice!,
                            style: DesktopType.caption.copyWith(
                              color: tokens
                                  .semantic(DesktopTone.danger)
                                  .foreground,
                              fontWeight: FontWeight.w500,
                            ),
                          ),
                        ),
                        InkWell(
                          onTap: () => setState(() => _submitNotice = null),
                          borderRadius: BorderRadius.circular(6),
                          child: Padding(
                            padding: const EdgeInsets.all(2),
                            child: DesktopIcon(
                              DesktopGlyph.close,
                              size: 14,
                              color: tokens
                                  .semantic(DesktopTone.danger)
                                  .foreground,
                            ),
                          ),
                        ),
                      ],
                    ),
                  ),
                ),
              if (widget.headerBar != null)
                Padding(
                  padding: const EdgeInsets.only(bottom: 6),
                  child: widget.headerBar!,
                ),
              if (widget.reeditActive ||
                  (widget.reeditError != null &&
                      widget.reeditError!.isNotEmpty))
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
              if (busyMentioned.isNotEmpty)
                _buildSteerPreviewBar(tokens, busyMentioned),
              if (_attachments.isNotEmpty) _buildAttachmentsStrip(),
              LayoutBuilder(
                builder: (context, constraints) => OverlayPortal(
                  controller: _mentionPortal,
                  overlayChildBuilder: (overlayContext) {
                    if (candidates.isEmpty) return const SizedBox.shrink();
                    return CompositedTransformFollower(
                      link: _composerLayerLink,
                      showWhenUnlinked: false,
                      targetAnchor: Alignment.topLeft,
                      followerAnchor: Alignment.bottomLeft,
                      offset: const Offset(0, -6),
                      child: Align(
                        alignment: Alignment.bottomLeft,
                        child: TextFieldTapRegion(
                          child: Material(
                            color: Colors.transparent,
                            child: _buildMentionPopover(
                              tokens,
                              candidates,
                              constraints.maxWidth.clamp(0.0, 420.0),
                            ),
                          ),
                        ),
                      ),
                    );
                  },
                  child: CompositedTransformTarget(
                    link: _composerLayerLink,
                    child: Focus(
                      onKeyEvent: (_, event) {
                        if (event is! KeyDownEvent) {
                          return KeyEventResult.ignored;
                        }
                        final composing = widget.controller.value.composing;
                        if (composing.isValid && !composing.isCollapsed) {
                          return KeyEventResult.ignored;
                        }
                        if (candidates.isNotEmpty) {
                          if (event.logicalKey ==
                              LogicalKeyboardKey.arrowDown) {
                            _moveHighlight(1, candidates.length);
                            return KeyEventResult.handled;
                          }
                          if (event.logicalKey == LogicalKeyboardKey.arrowUp) {
                            _moveHighlight(-1, candidates.length);
                            return KeyEventResult.handled;
                          }
                          if (!HardwareKeyboard.instance.isShiftPressed &&
                              (event.logicalKey == LogicalKeyboardKey.enter ||
                                  event.logicalKey == LogicalKeyboardKey.tab)) {
                            final idx =
                                _mentionHighlightIndex % candidates.length;
                            _applyCandidate(candidates[idx]);
                            return KeyEventResult.handled;
                          }
                          if (event.logicalKey == LogicalKeyboardKey.escape) {
                            setState(() => _mentionQuery = null);
                            return KeyEventResult.handled;
                          }
                        }
                        if (event.logicalKey == LogicalKeyboardKey.escape) {
                          if (widget.quote != null &&
                              widget.onCancelQuote != null) {
                            widget.onCancelQuote!();
                            return KeyEventResult.handled;
                          }
                          if ((widget.reeditActive ||
                                  widget.reeditError != null) &&
                              !widget.reeditBusy &&
                              widget.onCancelReedit != null) {
                            widget.onCancelReedit!();
                            return KeyEventResult.handled;
                          }
                        }
                        if (event.logicalKey == LogicalKeyboardKey.enter &&
                            !HardwareKeyboard.instance.isShiftPressed &&
                            !HardwareKeyboard.instance.isControlPressed &&
                            !HardwareKeyboard.instance.isMetaPressed) {
                          if (hasDraft) {
                            _submit();
                            return KeyEventResult.handled;
                          }
                        }
                        return KeyEventResult.ignored;
                      },
                      child: DropTarget(
                        enable: widget.enabled && !isBusy,
                        onDragEntered: (_) {
                          if (widget.enabled && !isBusy) {
                            setState(() => _dragging = true);
                          }
                        },
                        onDragExited: (_) => setState(() => _dragging = false),
                        onDragDone: _drop,
                        child: DesktopComposerShell(
                          dragging: _dragging,
                          dragLabel: '松开添加附件',
                          recoil: widget.sending || _submitting,
                          focused: _focused,
                          busy: isGroupBusy,
                          child: Column(
                            crossAxisAlignment: CrossAxisAlignment.stretch,
                            children: [
                              ConstrainedBox(
                                constraints: const BoxConstraints(
                                  minHeight: 44,
                                  maxHeight: 144,
                                ),
                                child: TextField(
                                  controller: widget.controller,
                                  focusNode: widget.focusNode,
                                  enabled: widget.enabled,
                                  minLines: 1,
                                  maxLines: 6,
                                  style: DesktopType.body.copyWith(
                                    fontSize: 14,
                                    height: 1.45,
                                  ),
                                  decoration: InputDecoration(
                                    isDense: true,
                                    filled: false,
                                    border: InputBorder.none,
                                    enabledBorder: InputBorder.none,
                                    focusedBorder: InputBorder.none,
                                    disabledBorder: InputBorder.none,
                                    contentPadding: const EdgeInsets.fromLTRB(
                                      16,
                                      12,
                                      16,
                                      4,
                                    ),
                                    hintText: isGroupBusy
                                        ? '有成员正在执行中：直接发送不打断在途任务，其他空闲成员可响应'
                                        : '直接描述问题或任务，输入 @ 可提及群成员，支持添加图片或附件',
                                    hintStyle: DesktopType.body.copyWith(
                                      fontSize: 14,
                                      height: 1.45,
                                      color: tokens.textMuted,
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
                                ),
                              Padding(
                                padding: const EdgeInsets.fromLTRB(
                                  12,
                                  0,
                                  12,
                                  10,
                                ),
                                child: Row(
                                  children: [
                                    Tooltip(
                                      message: '添加附件（最多 5 个，单个 ≤20MB）',
                                      child: InkWell(
                                        onTap: widget.enabled
                                            ? _pickFiles
                                            : null,
                                        borderRadius: BorderRadius.circular(6),
                                        child: SizedBox(
                                          width: 24,
                                          height: 24,
                                          child: Center(
                                            child: DesktopIcon(
                                              DesktopGlyph.paperclip,
                                              size: 12,
                                              color: tokens.textMuted,
                                            ),
                                          ),
                                        ),
                                      ),
                                    ),
                                    DesktopButton.icon(
                                      tooltip: '提及成员',
                                      size: 28,
                                      onPressed: widget.enabled
                                          ? () {
                                              final value =
                                                  widget.controller.value;
                                              final at = value.selection.isValid
                                                  ? value.selection.end
                                                  : value.text.length;
                                              final insert =
                                                  at > 0 &&
                                                      value.text[at - 1]
                                                          .trim()
                                                          .isNotEmpty
                                                  ? ' @'
                                                  : '@';
                                              widget
                                                  .controller
                                                  .value = TextEditingValue(
                                                text: value.text.replaceRange(
                                                  at,
                                                  at,
                                                  insert,
                                                ),
                                                selection:
                                                    TextSelection.collapsed(
                                                      offset:
                                                          at + insert.length,
                                                    ),
                                              );
                                              widget.focusNode.requestFocus();
                                            }
                                          : null,
                                      child: const Text('@'),
                                    ),
                                    const Spacer(),
                                    DesktopComposerActionCluster(
                                      busy: isGroupBusy,
                                      hasDraft: hasDraft,
                                      sending: isBusy,
                                      canSend:
                                          hasDraft && widget.enabled && !isBusy,
                                      interruptLabel: '打断并新开',
                                      sendTooltip: hasBusyMention
                                          ? (_preferQueueInsteadOfSteer
                                                ? '排队发送'
                                                : '中途追加发送')
                                          : '发送 (Enter)',
                                      stopTooltip: '强制打断当前协作',
                                      onStop: widget.onInterruptAll,
                                      onInterruptAndSend: () =>
                                          _submit(forceInterrupt: true),
                                      onSend: () => _submit(),
                                    ),
                                  ],
                                ),
                              ),
                            ],
                          ),
                        ),
                      ),
                    ),
                  ),
                ),
              ),
            ],
          ),
        ),
      ),
    );
  }

  List<BotGroupMemberModel> _findBusyMentionedMembers() {
    final text = widget.controller.text;
    if (text.isEmpty || !text.contains('@') || widget.liveActivities.isEmpty) {
      return const [];
    }
    final activeIds = {for (final a in widget.liveActivities) a.botId};
    final mentions = extractGroupMentions(text, widget.members);
    return widget.members
        .where(
          (member) =>
              activeIds.contains(member.botId) &&
              (mentions.all || mentions.botIds.contains(member.botId)),
        )
        .toList();
  }

  Widget _buildSteerPreviewBar(
    RcodexDesktopTokens tokens,
    List<BotGroupMemberModel> busyMentioned,
  ) {
    final steerable = busyMentioned.where((m) => m.canSteer).toList();
    final queueOnly = busyMentioned.where((m) => !m.canSteer).toList();
    final hasAnySteerable = steerable.isNotEmpty;

    final String message;
    if (!hasAnySteerable) {
      message =
          '${queueOnly.map((m) => '@${m.displayName}').join('、')} 暂不支持中途追加，发送后将排队等本轮完成';
    } else if (_preferQueueInsteadOfSteer) {
      message =
          '已改为排队，发送后将在 ${busyMentioned.map((m) => '@${m.displayName}').join('、')} 本轮完成后处理';
    } else if (queueOnly.isNotEmpty) {
      message =
          '中途追加 ${steerable.map((m) => '@${m.displayName}').join('、')} · 排队 ${queueOnly.map((m) => '@${m.displayName}').join('、')}';
    } else {
      message =
          '将向 ${steerable.map((m) => '@${m.displayName}').join('、')} 中途追加要求（不中断当前工作）';
    }

    final usePrimary = hasAnySteerable && !_preferQueueInsteadOfSteer;
    return Padding(
      padding: const EdgeInsets.only(bottom: 6),
      child: DesktopSurface(
        elevation: DesktopElevation.well,
        radius: DesktopRadius.lg,
        color: usePrimary
            ? Color.alphaBlend(
                tokens.primary.withValues(alpha: 0.08),
                tokens.surfaceWell,
              )
            : tokens.surfaceWell,
        padding: const EdgeInsets.symmetric(horizontal: 12, vertical: 6),
        child: Row(
          children: [
            DesktopIcon(
              usePrimary ? DesktopGlyph.zap : DesktopGlyph.hourglass,
              size: 14,
              color: usePrimary ? tokens.primary : tokens.textMuted,
            ),
            const SizedBox(width: 6),
            Expanded(
              child: Text(
                message,
                maxLines: 1,
                overflow: TextOverflow.ellipsis,
                style: DesktopType.caption.copyWith(color: tokens.textPrimary),
              ),
            ),
            if (hasAnySteerable)
              DesktopButton(
                height: 24,
                kind: DesktopButtonKind.secondary,
                onPressed: () => setState(
                  () =>
                      _preferQueueInsteadOfSteer = !_preferQueueInsteadOfSteer,
                ),
                child: Text(
                  _preferQueueInsteadOfSteer ? '恢复中途追加' : '改为本轮后排队',
                  style: DesktopType.caption.copyWith(fontSize: 11.5),
                ),
              ),
          ],
        ),
      ),
    );
  }

  Widget _buildAttachmentsStrip() {
    return Padding(
      padding: const EdgeInsets.only(bottom: 6),
      child: Wrap(
        spacing: 8,
        runSpacing: 8,
        children: [
          for (var i = 0; i < _attachments.length; i++)
            DesktopPendingAttachmentTile(
              name: _attachments[i].name,
              sizeBytes: _attachments[i].size,
              imageProvider:
                  isSupportedSessionImageAttachment(_attachments[i].name)
                  ? FileImage(File(_attachments[i].path))
                  : null,
              onRemove: () => setState(() => _attachments.removeAt(i)),
            ),
        ],
      ),
    );
  }
}
