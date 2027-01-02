part of 'botgroup_message_card.dart';

/// 群聊本地乐观发送气泡：点击发送 0ms 上屏，支持上传中/延迟发送中与失败原地重试。
class BotGroupPendingUserMessageCard extends StatefulWidget {
  const BotGroupPendingUserMessageCard({
    super.key,
    required this.localId,
    this.continuation = false,
    required this.senderName,
    required this.content,
    required this.createdAt,
    required this.members,
    this.authConfig,
    this.attachmentNames = const [],
    this.pendingImages = const [],
    this.uploadingAttachments = false,
    this.hasLiveActivities = false,
    this.failed = false,
    this.confirming = false,
    this.unconfirmed = false,
    this.errorMessage,
    this.onRetry,
    this.onEditToDraft,
    this.onDismiss,
  });

  final bool continuation;
  final String localId;
  final String senderName;
  final String content;
  final String createdAt;
  final List<BotGroupMemberModel> members;
  final AuthConfig? authConfig;
  final List<String> attachmentNames;
  final List<PendingSessionAttachmentModel> pendingImages;
  final bool uploadingAttachments;
  final bool hasLiveActivities;
  final bool failed;
  final bool confirming, unconfirmed;
  final String? errorMessage;
  final VoidCallback? onRetry;
  final VoidCallback? onEditToDraft;
  final VoidCallback? onDismiss;

  @override
  State<BotGroupPendingUserMessageCard> createState() =>
      _BotGroupPendingUserMessageCardState();
}

class _BotGroupPendingUserMessageCardState
    extends State<BotGroupPendingUserMessageCard> {
  static const Duration _textSendingRevealDelay = Duration(milliseconds: 180);

  Timer? _revealTimer;
  bool _showDelayedTextSending = false;

  bool get _needsDelayedTextSending =>
      !widget.failed && !widget.confirming && !widget.unconfirmed &&
      !widget.uploadingAttachments &&
      !widget.hasLiveActivities;

  @override
  void initState() {
    super.initState();
    _syncRevealTimer(hadActiveSpinner: false);
  }

  @override
  void didUpdateWidget(covariant BotGroupPendingUserMessageCard oldWidget) {
    super.didUpdateWidget(oldWidget);
    final localChanged = oldWidget.localId != widget.localId;
    final hadActiveSpinner =
        !localChanged &&
        !oldWidget.failed &&
        (oldWidget.uploadingAttachments ||
            (!oldWidget.hasLiveActivities && _showDelayedTextSending));
    if (localChanged) {
      _revealTimer?.cancel();
      _revealTimer = null;
      _showDelayedTextSending = false;
    }
    _syncRevealTimer(hadActiveSpinner: hadActiveSpinner);
  }

  void _syncRevealTimer({required bool hadActiveSpinner}) {
    if (!_needsDelayedTextSending) {
      _revealTimer?.cancel();
      _revealTimer = null;
      if (_showDelayedTextSending) {
        _showDelayedTextSending = false;
      }
      return;
    }
    // 若附件刚刚上传完成直接切到提交消息，保持转圈连续显现，避免状态行闪烁。
    if (hadActiveSpinner) {
      _revealTimer?.cancel();
      _revealTimer = null;
      _showDelayedTextSending = true;
      return;
    }
    if (_showDelayedTextSending || _revealTimer != null) return;
    _revealTimer = Timer(_textSendingRevealDelay, () {
      _revealTimer = null;
      if (!mounted || !_needsDelayedTextSending) return;
      setState(() => _showDelayedTextSending = true);
    });
  }

  @override
  void dispose() {
    _revealTimer?.cancel();
    _revealTimer = null;
    super.dispose();
  }

  @override
  Widget build(BuildContext context) {
    final tokens = context.appThemeTokens;
    final timeLabel = formatBotGroupMessageClock(widget.createdAt);
    final bubbleColor = widget.failed
        ? tokens.dangerSoft
        : Theme.of(context).brightness == Brightness.dark
        ? tokens.surfaceSoft
        : tokens.primarySoft;

    final showUploading = !widget.failed && widget.uploadingAttachments;
    final showStaticLiveSending =
        !widget.failed &&
        !widget.uploadingAttachments &&
        widget.hasLiveActivities;
    final showDelayedTextSpinner =
        _needsDelayedTextSending && _showDelayedTextSending;
    final showSendingStatus =
        showUploading || showStaticLiveSending || showDelayedTextSpinner;
    final showSpinner = showUploading || showDelayedTextSpinner;

    return _userColumn(
      continuation: widget.continuation,
      avatar: widget.continuation
          ? null
          : AccountUserAvatar(
              store: AppScope.of(context).accountProfile,
              size: 32,
              authConfig: widget.authConfig,
            ),

      Column(
        key: ValueKey('botgroup-pending-msg-${widget.localId}'),
        crossAxisAlignment: CrossAxisAlignment.end,
        children: [
          if (!widget.continuation) ...[
            Row(
              mainAxisAlignment: MainAxisAlignment.end,
              children: [
                if (timeLabel.isNotEmpty) _clock(context, timeLabel),
                const SizedBox(width: 6),
                Flexible(
                  child: Text(
                    widget.senderName,
                    maxLines: 1,
                    overflow: TextOverflow.ellipsis,
                    style: Theme.of(context).textTheme.labelMedium?.copyWith(
                      fontWeight: FontWeight.w700,
                    ),
                  ),
                ),
              ],
            ),
            const SizedBox(height: 3),
          ],
          if (widget.content.trim().isNotEmpty)
            Container(
              padding: const EdgeInsets.symmetric(horizontal: 12, vertical: 10),
              decoration: BoxDecoration(
                color: bubbleColor,
                borderRadius: BorderRadius.circular(14),
              ),
              child: BotGroupUserMessageRichText(
                content: widget.content,
                members: widget.members,
              ),
            ),
          if (widget.pendingImages.isNotEmpty)
            PendingImageStrip(images: widget.pendingImages),
          if (widget.attachmentNames.isNotEmpty) ...[
            const SizedBox(height: 6),
            Wrap(
              alignment: WrapAlignment.end,
              spacing: 6,
              runSpacing: 4,
              children: [
                for (final name in widget.attachmentNames)
                  Container(
                    padding: const EdgeInsets.symmetric(
                      horizontal: 8,
                      vertical: 4,
                    ),
                    decoration: BoxDecoration(
                      color: tokens.surfaceSoft,
                      borderRadius: BorderRadius.circular(8),
                    ),
                    child: Row(
                      mainAxisSize: MainAxisSize.min,
                      children: [
                        Icon(
                          Icons.attach_file_rounded,
                          size: 13,
                          color: tokens.textSecondary,
                        ),
                        const SizedBox(width: 4),
                        ConstrainedBox(
                          constraints: const BoxConstraints(maxWidth: 160),
                          child: Text(
                            name,
                            maxLines: 1,
                            overflow: TextOverflow.ellipsis,
                            style: Theme.of(context).textTheme.labelSmall
                                ?.copyWith(color: tokens.textSecondary),
                          ),
                        ),
                      ],
                    ),
                  ),
              ],
            ),
          ],
          if (widget.confirming || widget.unconfirmed)
            TextButton(
              onPressed: widget.unconfirmed ? widget.onRetry : null,
              style: TextButton.styleFrom(
                minimumSize: const Size(44,44),
                foregroundColor: tokens.primary,
                disabledForegroundColor: tokens.textSecondary,
              ),
              child: Text(
                widget.confirming ? context.tr('发送结果确认中…') : context.tr('暂未确认送达，点此重试'),
                maxLines: 1, overflow: TextOverflow.ellipsis,
              ),
            )
          else if (!widget.failed)
            AnimatedSwitcher(
              duration: const Duration(milliseconds: 140),
              child: showSendingStatus
                  ? Padding(
                      key: ValueKey(
                        'botgroup-pending-status-${showSpinner ? 'spin' : 'text'}',
                      ),
                      padding: const EdgeInsets.only(top: 5),
                      child: Row(
                        mainAxisSize: MainAxisSize.min,
                        children: [
                          if (showSpinner) ...[
                            SizedBox.square(
                              key: const ValueKey('botgroup-pending-spinner'),
                              dimension: 11,
                              child: CircularProgressIndicator(
                                strokeWidth: 1.8,
                                color: tokens.primary,
                              ),
                            ),
                            const SizedBox(width: 6),
                          ],
                          Text(
                            showUploading
                                ? context.tr('正在上传附件…')
                                : context.tr('发送中…'),
                            style: Theme.of(context).textTheme.labelSmall
                                ?.copyWith(color: tokens.textMuted),
                          ),
                        ],
                      ),
                    )
                  : const SizedBox.shrink(
                      key: ValueKey('botgroup-pending-status-hidden'),
                    ),
            )
          else ...[
            const SizedBox(height: 5),
            Wrap(
              alignment: WrapAlignment.end,
              crossAxisAlignment: WrapCrossAlignment.center,
              spacing: 8,
              runSpacing: 4,
              children: [
                Row(
                  mainAxisSize: MainAxisSize.min,
                  children: [
                    Icon(
                      Icons.error_outline_rounded,
                      size: 14,
                      color: tokens.danger,
                    ),
                    const SizedBox(width: 4),
                    ConstrainedBox(
                      constraints: const BoxConstraints(maxWidth: 180),
                      child: Text(
                        (widget.errorMessage?.trim().isNotEmpty == true)
                            ? '${context.tr('发送失败')} · ${widget.errorMessage!.trim()}'
                            : context.tr('发送失败'),
                        maxLines: 1,
                        overflow: TextOverflow.ellipsis,
                        style: Theme.of(context).textTheme.labelSmall?.copyWith(
                          color: tokens.danger,
                          fontWeight: FontWeight.w600,
                        ),
                      ),
                    ),
                  ],
                ),
                if (widget.onRetry != null)
                  TextButton(
                    key: ValueKey('botgroup-pending-retry-${widget.localId}'),
                    style: TextButton.styleFrom(
                      padding: const EdgeInsets.symmetric(
                        horizontal: 10,
                        vertical: 6,
                      ),
                      minimumSize: const Size(
                        AppLayoutTokens.minimumTouchTarget,
                        AppLayoutTokens.minimumTouchTarget,
                      ),
                      tapTargetSize: MaterialTapTargetSize.padded,
                    ),
                    onPressed: widget.onRetry,
                    child: Text(
                      context.tr('重试'),
                      style: Theme.of(context).textTheme.labelSmall?.copyWith(
                        color: tokens.primary,
                        fontWeight: FontWeight.w700,
                      ),
                    ),
                  ),
                if (widget.onEditToDraft != null)
                  TextButton(
                    key: ValueKey('botgroup-pending-edit-${widget.localId}'),
                    style: TextButton.styleFrom(
                      padding: const EdgeInsets.symmetric(
                        horizontal: 10,
                        vertical: 6,
                      ),
                      minimumSize: const Size(
                        AppLayoutTokens.minimumTouchTarget,
                        AppLayoutTokens.minimumTouchTarget,
                      ),
                      tapTargetSize: MaterialTapTargetSize.padded,
                    ),
                    onPressed: widget.onEditToDraft,
                    child: Text(
                      context.tr('编辑'),
                      style: Theme.of(context).textTheme.labelSmall?.copyWith(
                        color: tokens.textSecondary,
                      ),
                    ),
                  ),
                if (widget.onDismiss != null)
                  IconButton(
                    key: ValueKey('botgroup-pending-dismiss-${widget.localId}'),
                    icon: Icon(
                      Icons.close_rounded,
                      size: 16,
                      color: tokens.textMuted,
                    ),
                    padding: EdgeInsets.zero,
                    constraints: const BoxConstraints(
                      minWidth: AppLayoutTokens.minimumTouchTarget,
                      minHeight: AppLayoutTokens.minimumTouchTarget,
                    ),
                    onPressed: widget.onDismiss,
                    tooltip: context.tr('移除'),
                  ),
              ],
            ),
          ],
        ],
      ),
    );
  }
}
