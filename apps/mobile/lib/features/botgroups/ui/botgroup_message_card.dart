import '../../../models/content_preview_kind.dart';
import '../../../widgets/gateway_file_actions.dart'
    show openRemoteTextDocumentPreview, previewBudget;
import 'package:flutter/services.dart' show Clipboard, ClipboardData;
import 'package:rcodex_protocol/models/message_quote_ref.dart';
import '../../../utils/app_haptics.dart';
import '../../../widgets/app_toast.dart';
import 'botgroup_hit_targets.dart';
import 'package:flutter/semantics.dart' show CustomSemanticsAction;
import '../../../widgets/dispatch/dispatch_body.dart';
import '../../../models/attachment_file_cache_key.dart';
import 'dart:async';

import 'package:flutter/material.dart';

import '../../../l10n/app_text.dart';
import '../../../models/auth_config.dart';
import '../../../models/botgroup.dart';
import '../../../models/session_attachment.dart';
import '../../../theme/app_layout_tokens.dart';
import '../../../theme/app_motion.dart';
import '../../../theme/app_theme_tokens.dart';
import '../../../theme/app_wallpaper_probe.dart';
import '../../../widgets/account_avatar.dart';
import '../../../widgets/chat_image_preview.dart';
import '../../../widgets/pending_image_strip.dart';
import '../../../widgets/markdown_message_content.dart';
import '../../../widgets/message_meta_formatters.dart';
import '../../../widgets/message_quote_widgets.dart';
import '../../../widgets/motion/agent_avatar_badge.dart';
import '../../../widgets/plan/archived_plan_card.dart';
import '../../../widgets/taskbots/taskbot_avatar.dart';
import '../../../widgets/botgroups/botgroup_ask_user_card.dart';
import '../../../widgets/botgroups/botgroup_ask_user_state.dart';
import '../../../widgets/botgroups/botgroup_claim_and_markdown_mentions.dart';
import '../../../widgets/botgroups/botgroup_file_actions.dart';
import '../../../widgets/botgroups/botgroup_memory_widgets.dart';
import '../../../widgets/botgroups/botgroup_mention_widgets.dart';
import '../../../widgets/botgroups/botgroup_steer_widgets.dart';
import '../../../di/app_scope.dart';
import '../state/botgroup_message_api.dart';

export '../../../widgets/message_meta_formatters.dart';

part 'botgroup_message_presence.dart';
part 'botgroup_message_footer.dart';
part 'botgroup_message_attachments.dart';
part 'botgroup_pending_user_message_card.dart';

class BotGroupMessageCard extends StatelessWidget {
  const BotGroupMessageCard({
    super.key,
    required this.message,
    this.continuation = false,
    this.groupId,
    this.gatewayConfig,
    this.namespaceId,
    this.gatewayApi = const BotGroupMessageApi(),
    this.members = const [],
    this.allMessages = const [],
    this.liveActivities = const [],
    this.lastUserMessageSeq,
    this.askSending = false,
    this.askDismissing = false,
    this.highlighted = false,
    this.memoryCaptureOverride,
    this.onOption,
    this.onConfirmAskReply,
    this.onDismissAsk,
    this.onPrefillDraft,
    this.onOpenLiveDetail,
    this.onJumpToReply,
    this.onLongPressMessage,
    this.onQuote,
    this.onMentionAvatar,
  });

  final bool continuation;
  final BotGroupMessageModel message;
  final String? groupId;
  final AuthConfig? gatewayConfig;
  final String? namespaceId;
  final BotGroupMessageApi gatewayApi;
  final List<BotGroupMemberModel> members;
  final List<BotGroupMessageModel> allMessages;
  final List<BotGroupLiveActivityModel> liveActivities;
  final int? lastUserMessageSeq;
  final bool askSending;
  final bool askDismissing;
  final bool highlighted;
  final BotGroupMemoryCaptureModel? memoryCaptureOverride;
  final Future<bool> Function(String text, int index)? onOption;
  final BotGroupAskReplyCallback? onConfirmAskReply;
  final VoidCallback? onDismissAsk;
  final ValueChanged<String>? onPrefillDraft;
  final ValueChanged<String>? onOpenLiveDetail;
  final ValueChanged<int>? onJumpToReply;
  final VoidCallback? onLongPressMessage;
  final ValueChanged<MessageQuoteRef>? onQuote;
  final VoidCallback? onMentionAvatar;

  @override
  Widget build(BuildContext context) {
    final tokens = context.appThemeTokens;

    if (message.kind == 'stage_event') return _stageEvent(context, tokens);

    final isUser = message.senderType == 'user';
    // 列表已留 12dp，窄屏减少额外留白，给代码块保留阅读宽度。
    final rightInset = MediaQuery.sizeOf(context).width <= 360 ? 10.0 : 20.0;
    final dispatched = isUser && message.dispatchedFrom != null;
    Widget wrapBody(Widget child) => dispatched
        ? DispatchBody(
            key: ValueKey((message.groupId, message.seq)),
            background: context.appThemeTokens.surfaceSoft,
            child: child,
          )
        : child;
    final effectiveConfig = gatewayConfig ?? TaskBotAvatarScope.of(context);
    final profile = isUser ? AppScope.of(context).accountProfile : null;
    String senderName() =>
        profile?.effectiveDisplayNameFor(effectiveConfig) ?? message.senderName;
    Widget nameLabel(BuildContext context) => Text(
      senderName(),
      maxLines: 1,
      overflow: TextOverflow.ellipsis,
      style: Theme.of(
        context,
      ).textTheme.labelMedium?.copyWith(fontWeight: FontWeight.w700),
    );
    final timeLabel = formatBotGroupMessageClock(message.createdAt);
    final askState = (message.askUser && !isUser)
        ? resolveBotGroupAskCardState(
            message: message,
            allMessages: allMessages,
            lastUserMessageSeq: lastUserMessageSeq,
          )
        : null;

    BotGroupMemberModel? senderMember;
    if (!isUser) {
      if (message.senderBotId != null && message.senderBotId!.isNotEmpty) {
        for (final m in members) {
          if (m.botId == message.senderBotId) {
            senderMember = m;
            break;
          }
        }
      }
      senderMember ??= resolveBotGroupMemberByToken(
        message.senderName,
        members,
      );
    }
    // 历史消息优先使用发言落盘时的模型与推理强度快照，仅模型缺省时回退成员当前配置。
    final modelAndEffort = !isUser
        ? formatBotGroupModelAndEffort(
            model: message.senderModel?.trim().isNotEmpty == true
                ? message.senderModel
                : senderMember?.model,
            provider: senderMember?.provider,
            reasoningEffort: message.senderReasoningEffort,
          )
        : null;
    final usage = !isUser ? message.usage : null;
    final usageLabel = usage != null ? formatBotGroupUsageLabel(usage) : '';
    final presenceState = _resolveBotMessagePresence(
      isUser: isUser,
      senderMember: senderMember,
    );

    final body = Column(
      crossAxisAlignment: isUser
          ? CrossAxisAlignment.end
          : CrossAxisAlignment.start,
      children: [
        if (!continuation) ...[
          Wrap(
            alignment: isUser ? WrapAlignment.end : WrapAlignment.start,
            spacing: 6,
            crossAxisAlignment: WrapCrossAlignment.center,
            children: [
              if (isUser && timeLabel.isNotEmpty) _clock(context, timeLabel),
              if (profile == null)
                nameLabel(context)
              else
                ListenableBuilder(
                  listenable: profile,
                  builder: (context, _) => nameLabel(context),
                ),
              if (!isUser && message.senderIsLead)
                Text(
                  context.tr('负责人'),
                  style: Theme.of(context).textTheme.labelSmall?.copyWith(
                    color: tokens.primary,
                    fontWeight: FontWeight.w600,
                  ),
                ),
              if (modelAndEffort != null)
                Text(
                  modelAndEffort,
                  style: Theme.of(
                    context,
                  ).textTheme.labelSmall?.copyWith(color: tokens.textMuted),
                ),
              if (usage != null && usageLabel.isNotEmpty)
                Tooltip(
                  message: formatBotGroupUsageTooltip(context, usage),
                  child: Text(
                    usageLabel,
                    key: ValueKey('botgroup-msg-usage-${message.seq}'),
                    style: Theme.of(context).textTheme.labelSmall?.copyWith(
                      color: tokens.textMuted,
                      fontFeatures: const [FontFeature.tabularFigures()],
                    ),
                  ),
                ),
              if (!isUser && timeLabel.isNotEmpty)
                Text(
                  timeLabel,
                  style: Theme.of(context).textTheme.labelSmall?.copyWith(
                    color: tokens.textMuted,
                    fontFeatures: const [FontFeature.tabularFigures()],
                  ),
                ),
            ],
          ),
          const SizedBox(height: 3),
        ],
        if (message.kind == 'chat' &&
            message.senderType == 'bot' &&
            message.plan != null &&
            !message.plan!.isEmpty &&
            message.content.trim() != '[PASS]') ...[
          ArchivedPlanCard(plan: message.plan!),
          if (message.quote != null)
            Padding(
              padding: const EdgeInsets.only(bottom: 4),
              child: MessageQuoteBubbleBlock(
                quote: message.quote!,
                onSolidBubble: isUser && !dispatched,
                onTap: () {
                  final seq = message.quote!.seq;
                  if (seq != null && seq > 0 && onJumpToReply != null) {
                    onJumpToReply!(seq);
                  }
                },
              ),
            ),
          if (message.content.trim().isNotEmpty) const SizedBox(height: 4),
        ],
        if (message.quote != null)
          Padding(
            padding: const EdgeInsets.only(bottom: 4),
            child: MessageQuoteBubbleBlock(
              quote: message.quote!,
              onSolidBubble: isUser && !dispatched,
              onTap: () {
                final seq = message.quote!.seq;
                if (seq != null && seq > 0 && onJumpToReply != null) {
                  onJumpToReply!(seq);
                }
              },
            ),
          ),
        if (message.content.trim().isNotEmpty)
          Container(
            padding: isUser
                ? const EdgeInsets.symmetric(horizontal: 12, vertical: 10)
                : EdgeInsets.zero,
            decoration: isUser
                ? BoxDecoration(
                    border: dispatched
                        ? Border(
                            left: BorderSide(width: 2, color: tokens.primary),
                          )
                        : null,
                    color:
                        dispatched ||
                            Theme.of(context).brightness == Brightness.dark
                        ? tokens.surfaceSoft
                        : tokens.primarySoft,
                    borderRadius: BorderRadius.circular(14),
                  )
                : null,
            child: wrapBody(
              SelectionArea(
                contextMenuBuilder: (selectionContext, selectableRegionState) {
                  final buttonItems = [
                    ...selectableRegionState.contextMenuButtonItems,
                    if (onLongPressMessage != null)
                      ContextMenuButtonItem(
                        label: selectionContext.tr('更多操作'),
                        onPressed: () {
                          ContextMenuController.removeAny();
                          onLongPressMessage!();
                        },
                      ),
                  ];
                  return AdaptiveTextSelectionToolbar.buttonItems(
                    anchors: selectableRegionState.contextMenuAnchors,
                    buttonItems: buttonItems,
                  );
                },
                child: isUser && !dispatched
                    ? BotGroupUserMessageRichText(
                        content: message.content,
                        members: members,
                        selectable: false,
                      )
                    : MarkdownMessageContent(
                        text: message.content,
                        messageSeq: message.seq,
                        groupImageSessionId: message.imageSessionId,
                        foregroundColor: tokens.textPrimary,
                        codeBackgroundColor: tokens.surface,
                        quoteAccentColor: tokens.primary,
                        gatewayConfig: gatewayConfig,
                        botGroupId: (groupId?.trim().isNotEmpty == true)
                            ? groupId!.trim()
                            : message.groupId.trim(),
                        namespaceId: namespaceId,
                        gatewayApi: gatewayApi,
                        allowHtmlPreview: !isUser,
                        extraInlineSyntaxes: [
                          BotGroupInlineCodeMentionSyntax(members),
                          BotGroupMentionInlineSyntax(members),
                        ],
                        extraBuilders: {
                          'bg-mention': BotGroupMentionElementBuilder(members),
                        },
                        syntaxCacheKey: buildBotGroupMentionSyntaxCacheKey(
                          members,
                        ),
                        // 正文区交由外层 SelectionArea 统一托管跨段落选区，不与单段 SelectableText 嵌套冲突。
                        selectable: false,
                      ),
              ),
            ),
          ),
        if (askState != null)
          BotGroupAskUserCard(
            question:
                (message.askUserQuestion?.trim().isNotEmpty == true ||
                    message.askUserOptions.isNotEmpty)
                ? message.askUserQuestion
                : context.tr('请回复确认此问题'),
            options: message.askUserOptions,
            senderName: message.senderName,
            status: askState.status,
            resolved: askState.isResolved,
            resolvedSummary: askState.matchedReply,
            sending: askSending,
            dismissing: askDismissing,
            onOption: onOption,
            onConfirmReply: onConfirmAskReply ?? (_) async => false,
            onPrefillReply: onPrefillDraft ?? (_) {},
            onDismiss: onDismissAsk,
          ),
        if (message.attachments.isNotEmpty)
          _BotGroupMessageAttachments(
            groupId: groupId?.trim().isNotEmpty == true
                ? groupId!.trim()
                : message.groupId.trim(),
            alignEnd: isUser,
            attachments: message.attachments,
            gatewayConfig: gatewayConfig,
            namespaceId: namespaceId,
            gatewayApi: gatewayApi,
          ),
        if (message.handoffs.isNotEmpty)
          BotGroupDelegationCards(
            senderName: senderName(),
            dispatchSeq: message.seq,
            handoffs: message.handoffs,
            members: members,
            messages: allMessages,
            liveActivities: liveActivities,
            onOpenLiveDetail: onOpenLiveDetail,
            onJumpToReply: onJumpToReply,
          ),
        if (!isUser &&
            ((message.memoryTrace?.hasActivity ?? false) ||
                ((memoryCaptureOverride ?? message.memoryCapture)
                        ?.hasActivity ??
                    false)))
          BotGroupMemorySection(
            memoryTrace: message.memoryTrace,
            memoryCapture: memoryCaptureOverride ?? message.memoryCapture,
            gatewayConfig: gatewayConfig,
            gatewayApi: gatewayApi,
          ),
      ],
    );
    final open = onLongPressMessage;
    return Semantics(
      customSemanticsActions: {
        CustomSemanticsAction(label: context.tr('更多操作')): ?open,
        if (!isUser && onMentionAvatar != null)
          CustomSemanticsAction(label: context.tr('@ ${message.senderName}')):
              onMentionAvatar!,
      },
      child: Material(
        color: highlighted
            ? tokens.warning.withValues(alpha: .12)
            : Colors.transparent,
        borderRadius: BorderRadius.circular(14),
        animationDuration: AppMotion.resolve(context, AppMotion.standard),
        child: Column(
          mainAxisSize: MainAxisSize.min,
          children: [
            isUser
                ? _userColumn(
                    body,
                    continuation: continuation,
                    avatar: AccountUserAvatar(
                      store: profile,
                      size: 32,
                      authConfig: effectiveConfig,
                      gatewayApi: gatewayApi,
                    ),
                  )
                : Row(
                    crossAxisAlignment: CrossAxisAlignment.start,
                    children: [
                      SizedBox(
                        width: 38.5,
                        child: continuation
                            ? null
                            : Builder(
                                builder: (context) {
                                  final avatar =
                                      TaskBotAvatarScope.resolveAvatar(
                                        context,
                                        direct: message.senderAvatar,
                                        member: senderMember?.avatar,
                                        botId:
                                            message.senderBotId ??
                                            senderMember?.botId,
                                      );
                                  final coreAvatar = avatar != null
                                      ? TaskBotAvatar(avatar: avatar, size: 32)
                                      : CircleAvatar(
                                          radius: 16,
                                          backgroundColor: tokens.primary
                                              .withValues(alpha: 0.14),
                                          child: Text(
                                            message.senderName.isNotEmpty
                                                ? message.senderName.substring(
                                                    0,
                                                    1,
                                                  )
                                                : 'B',
                                            style: Theme.of(context)
                                                .textTheme
                                                .labelMedium
                                                ?.copyWith(
                                                  color: tokens.primary,
                                                  fontWeight: FontWeight.w700,
                                                ),
                                          ),
                                        );
                                  final badge = AgentAvatarBadge(
                                    size: 32,
                                    state: presenceState,
                                    cutoutColor: tokens.surface,
                                    child: coreAvatar,
                                  );
                                  if (message.senderType != 'bot' ||
                                      onMentionAvatar == null) {
                                    return badge;
                                  }
                                  return _MentionAvatar(
                                    onMentionAvatar!,
                                    badge,
                                  );
                                },
                              ),
                      ),
                      const SizedBox(width: 6),
                      Expanded(
                        child: Padding(
                          padding: EdgeInsets.only(right: rightInset),
                          child: body,
                        ),
                      ),
                    ],
                  ),
            _MessageFooter(
              message: message,
              rightInset: rightInset,
              members: members,
              onOpen: onLongPressMessage,
              onQuote: onQuote,
              metadata: continuation && usageLabel.isNotEmpty
                  ? [
                      usageLabel,
                      if (timeLabel.isNotEmpty) timeLabel,
                    ].join(' · ')
                  : '',
            ),
          ],
        ),
      ),
    );
  }
}

Widget _clock(BuildContext context, String text) => Text(
  text,
  maxLines: 1,
  overflow: TextOverflow.ellipsis,
  style: Theme.of(context).textTheme.labelSmall?.copyWith(
    color: context.appThemeTokens.textMuted,
    fontFeatures: const [FontFeature.tabularFigures()],
  ),
);

double _userBodyWidth(double available) => (available * .90).clamp(0.0, 520.0);

Widget _userColumn(
  Widget child, {
  required bool continuation,
  required Widget? avatar,
}) => Row(
  crossAxisAlignment: CrossAxisAlignment.start,
  children: [
    Expanded(
      child: LayoutBuilder(
        builder: (_, bounds) => Align(
          alignment: Alignment.centerRight,
          child: ConstrainedBox(
            constraints: BoxConstraints(
              maxWidth: _userBodyWidth(bounds.maxWidth),
            ),
            child: child,
          ),
        ),
      ),
    ),
    const SizedBox(width: 9),
    SizedBox(width: 32, child: continuation ? null : avatar),
  ],
);
