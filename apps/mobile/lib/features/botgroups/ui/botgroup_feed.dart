import 'botgroup_hit_targets.dart';
import 'dart:async';
import 'package:flutter/material.dart';
import '../../../models/botgroup.dart';
import '../../../l10n/app_text.dart';

import '../../../models/auth_config.dart';
import '../../../models/session_attachment.dart';
import '../../../theme/app_system_ui.dart';
import '../../../theme/app_theme_tokens.dart';
import '../../../widgets/chat_message_region.dart';
import '../../../widgets/session_detail/older_events_load_header.dart';
import '../../../widgets/stale_cache_banner.dart';
import '../../../widgets/botgroups/botgroup_claim_and_markdown_mentions.dart';
import '../../../widgets/botgroups/botgroup_delegation_matcher.dart';
import '../../../widgets/botgroups/botgroup_workflow_cards.dart';
import '../../../widgets/motion/staggered_message_entrance.dart';
import '../state/botgroup_outbound_controller.dart';
import '../state/botgroup_conversation.dart';

sealed class TimelineEntry {
  const TimelineEntry();
}

final class ChatMessageEntry extends TimelineEntry {
  const ChatMessageEntry(this.message);
  final BotGroupMessageModel message;
}

final class ClaimMessageEntry extends TimelineEntry {
  const ClaimMessageEntry({
    required this.userMessageSeq,
    required this.userCreatedAt,
    required this.claim,
    required this.claimsCount,
    required this.isLatestUserTurn,
  });

  final int userMessageSeq;
  final String? userCreatedAt;
  final BotGroupClaimItem claim;
  final int claimsCount;
  final bool isLatestUserTurn;
}

final class PendingMessageEntry extends TimelineEntry {
  const PendingMessageEntry(this.pending);
  final PendingOutboundMessage pending;
}

// 按时间线相邻项判断，接手条和事件不能被跳过。待发消息等同本地用户消息。
bool continuesGroup(TimelineEntry previous, TimelineEntry current) {
  if (previous is ClaimMessageEntry || current is ClaimMessageEntry) {
    return false;
  }
  BotGroupMessageModel? message(TimelineEntry e) =>
      e is ChatMessageEntry ? e.message : null;
  final a = message(previous), b = message(current);
  if ((a?.kind ?? 'chat') != 'chat' || (b?.kind ?? 'chat') != 'chat') {
    return false;
  }
  final sender = a?.senderType ?? 'user';
  if (sender != (b?.senderType ?? 'user')) return false;
  if (sender == 'bot') {
    final id = a!.senderBotId ?? a.senderName;
    if (id.isEmpty ||
        id != (b!.senderBotId ?? b.senderName) ||
        a.senderModel != b.senderModel ||
        a.senderReasoningEffort != b.senderReasoningEffort) {
      return false;
    }
  } else if (sender == 'user') {
    final x = a?.dispatchedFrom, y = b?.dispatchedFrom;
    if (x?.sourceBotId != y?.sourceBotId ||
        x?.sourceThreadId != y?.sourceThreadId) {
      return false;
    }
  } else {
    return false;
  }
  DateTime? time(TimelineEntry e) => DateTime.tryParse(
    e is PendingMessageEntry
        ? e.pending.createdAt
        : (e as ChatMessageEntry).message.createdAt ?? '',
  )?.toLocal();
  final start = time(previous), end = time(current);
  return start != null &&
      end != null &&
      DateUtils.isSameDay(start, end) &&
      !end.isBefore(start) &&
      end.difference(start) <= const Duration(minutes: 5);
}

class BotGroupEntrances {
  final Set<String> seenEntranceKeys = <String>{};
  DateTime? _lastEntranceBurstAt;
  int _burstBatchCount = 0;

  String _entranceKeyFor(TimelineEntry entry) {
    return switch (entry) {
      PendingMessageEntry() => 'pending-${entry.pending.localId}',
      ClaimMessageEntry() =>
        'claim-${entry.userMessageSeq}-${entry.claim.botId}',
      ChatMessageEntry() =>
        entry.message.seq > 0
            ? 'msg-${entry.message.seq}'
            : 'msg-id-${entry.message.id}',
    };
  }

  Widget _wrapWithEntrance(
    TimelineEntry entry,
    int reverseIndex,
    Widget child,
  ) {
    final key = _entranceKeyFor(entry);
    final isNew = seenEntranceKeys.add(key);
    if (!isNew || reverseIndex >= 4) {
      return child;
    }
    final now = DateTime.now();
    if (_lastEntranceBurstAt != null &&
        now.difference(_lastEntranceBurstAt!) <
            const Duration(milliseconds: 300)) {
      _burstBatchCount += 1;
    } else {
      _lastEntranceBurstAt = now;
      _burstBatchCount = 1;
    }
    final fadeOnly = _burstBatchCount > 5;
    final delay = fadeOnly
        ? Duration.zero
        : Duration(milliseconds: (reverseIndex * 45).clamp(0, 180));
    final isOwnEntry = switch (entry) {
      PendingMessageEntry() => true,
      ClaimMessageEntry() => false,
      ChatMessageEntry() => entry.message.senderType == 'user',
    };
    return StaggeredMessageEntrance(
      key: ValueKey('entrance-$key'),
      delay: delay,
      fadeOnly: fadeOnly,
      scaleAlignment: isOwnEntry ? Alignment.bottomRight : Alignment.bottomLeft,
      child: child,
    );
  }
}

List<TimelineEntry> buildTimelineEntries(
  BotGroupConversation chat,
  List<BotGroupLiveActivityModel> activities,
  List<PendingOutboundMessage> pendingOutbound,
) {
  final lastUserSeq = chat.lastUserMessageSeq();
  final entries = <TimelineEntry>[];
  for (final msg in chat.messages) {
    entries.add(ChatMessageEntry(msg));
    if (msg.senderType == 'user' && msg.kind == 'chat') {
      final visibleClaims = filterVisibleClaims(msg);
      final isLatest = lastUserSeq != null && msg.seq == lastUserSeq;
      for (final claim in visibleClaims) {
        if (claim.note.trim().isEmpty) {
          final claimInfo = resolveBotGroupClaimDisplay(
            userMessageSeq: msg.seq,
            userCreatedAt: msg.createdAt,
            claim: claim,
            claimsCount: visibleClaims.length,
            members: chat.group.members,
            messages: chat.messages,
            liveActivities: activities,
            isLatestUserTurn: isLatest,
          );
          // 空 note 认领在回复完成后自动隐去，跳过入列以避免 ListView.separated 残留多余间距。
          if (claimInfo.status == BotGroupClaimTurnStatus.completed) {
            continue;
          }
        }
        entries.add(
          ClaimMessageEntry(
            userMessageSeq: msg.seq,
            userCreatedAt: msg.createdAt,
            claim: claim,
            claimsCount: visibleClaims.length,
            isLatestUserTurn: isLatest,
          ),
        );
      }
    }
  }
  for (final pending in pendingOutbound) {
    entries.add(PendingMessageEntry(pending));
  }
  return entries;
}

Widget buildBotGroupFeed(
  BuildContext context, {
  required BotGroupConversation chat,
  required BotGroupOutboundController outbound,
  required List<BotGroupLiveActivityModel> activities,
  required BotGroupEntrances entrances,
  required int epoch,
  required AuthConfig config,
  required String senderName,
  required bool hasTopBanners,
  required double topBarInset,
  required ValueNotifier<double> dockHeightNotifier,
  required ScrollController scrollController,
  required bool loading,
  required bool loadingOlder,
  required bool hasMore,
  required String? error,
  DateTime? lastSyncedAt,
  required VoidCallback loadFull,
  required VoidCallback loadOlder,
  required ValueChanged<String> openLive,
  required Widget Function(BotGroupMessageModel, bool) buildMessage,
}) {
  final entries = buildTimelineEntries(
    chat,
    activities,
    outbound.pendingOutbound,
  );
  // reverse 列表的分隔符位于当前条目的上方，与当前条目共用分组结果。
  bool continuation(int index) {
    final i = entries.length - 1 - index;
    return i > 0 && continuesGroup(entries[i - 1], entries[i]);
  }

  final tokens = context.appThemeTokens;
  late final emptyFeed = Padding(
    padding: EdgeInsets.only(top: hasTopBanners ? 0 : topBarInset),
    child: Center(
      child: Padding(
        padding: const EdgeInsets.all(24),
        child: Text(
          context.tr('暂无消息。可直接描述任务或输入 @ 提及群成员协作。'),
          textAlign: TextAlign.center,
          style: Theme.of(
            context,
          ).textTheme.bodyMedium?.copyWith(color: tokens.textMuted),
        ),
      ),
    ),
  );
  final hasCachedEntries = entries.isNotEmpty;
  final showStaleBanner = hasCachedEntries && error != null;
  final feedRegion = ChatMessageRegion(
    key: ValueKey(epoch),
    topPadding: hasTopBanners || showStaleBanner ? 8 : topBarInset,
    dockHeight: dockHeightNotifier,
    error: entries.isEmpty && !loading && error != null
        ? InitialLoadErrorCard(
            error: error,
            retrying: loading,
            onRetry: loadFull,
          )
        : null,
    child: entries.isEmpty
        ? (loading || error != null ? null : emptyFeed)
        : RepaintBoundary(
            child: MessageHitScope(
              child: ValueListenableBuilder<double>(
                valueListenable: dockHeightNotifier,
                builder: (context, dockHeight, _) => ListView.separated(
                  controller: scrollController,
                  reverse: true,
                  physics: const AlwaysScrollableScrollPhysics(),
                  padding: EdgeInsets.fromLTRB(
                    12,
                    hasTopBanners || showStaleBanner ? 12 : topBarInset,
                    12,
                    dockHeight + AppSystemUi.bottomSafeInset(context) + 12,
                  ),
                  itemCount: entries.length + (hasMore ? 1 : 0),
                  separatorBuilder: (_, index) =>
                      SizedBox(height: continuation(index) ? 4 : 14),
                  itemBuilder: (context, index) {
                    if (hasMore && index == entries.length) {
                      return Center(
                        child: loadingOlder
                            ? const OlderEventsLoadingIndicator()
                            : TextButton.icon(
                                onPressed: loadOlder,
                                icon: const Icon(
                                  Icons.history_rounded,
                                  size: 16,
                                ),
                                label: Text(context.tr('更早消息')),
                              ),
                      );
                    }
                    final entry = entries[entries.length - 1 - index];
                    final Widget entryWidget = switch (entry) {
                      PendingMessageEntry() => BotGroupPendingUserMessageCard(
                        continuation: continuation(index),
                        localId: entry.pending.localId,
                        senderName: senderName,
                        authConfig: config,
                        content: entry.pending.content,
                        createdAt: entry.pending.createdAt,
                        members: chat.group.members,
                        pendingImages: entry.pending.pendingAttachments
                            .where(
                              (e) => isSupportedSessionImageAttachment(e.name),
                            )
                            .toList(growable: false),
                        attachmentNames: entry.pending.pendingAttachments
                            .where(
                              (e) => !isSupportedSessionImageAttachment(e.name),
                            )
                            .map((e) => e.name)
                            .toList(growable: false),
                        uploadingAttachments:
                            entry.pending.uploadingAttachments,
                        hasLiveActivities: activities.isNotEmpty,
                        failed: entry.pending.failed,
                        confirming: entry.pending.status == OutboundStatus.confirming,
                        unconfirmed: entry.pending.status == OutboundStatus.unconfirmed,
                        errorMessage: entry.pending.errorMessage,
                        onRetry: entry.pending.canRetry && !outbound.sending
                            ? () => unawaited(
                                outbound.retryPendingOutbound(
                                  entry.pending.localId,
                                ),
                              )
                            : null,
                        onEditToDraft: entry.pending.failed && !outbound.sending
                            ? () => outbound.editFailedOutbound(
                                entry.pending.localId,
                              )
                            : null,
                        onDismiss: entry.pending.failed && !outbound.sending
                            ? () => outbound.dismissFailedOutbound(
                                entry.pending.localId,
                              )
                            : null,
                      ),
                      ClaimMessageEntry() => BotGroupClaimMessageItem(
                        userMessageSeq: entry.userMessageSeq,
                        userCreatedAt: entry.userCreatedAt,
                        claim: entry.claim,
                        claimsCount: entry.claimsCount,
                        members: chat.group.members,
                        messages: chat.messages,
                        liveActivities: activities,
                        isLatestUserTurn: entry.isLatestUserTurn,
                        onOpenLiveSheet: openLive,
                      ),
                      ChatMessageEntry() => buildMessage(
                        entry.message,
                        continuation(index),
                      ),
                    };
                    return entrances._wrapWithEntrance(
                      entry,
                      index,
                      entryWidget,
                    );
                  },
                ),
              ),
            ),
          ),
  );
  if (!showStaleBanner) return feedRegion;
  // 有缓存刷新失败时严禁压盖悬浮顶栏，严格置于 safeTop + toolbarHeight + 8 下方。
  return Column(
    children: [
      Padding(
        padding: EdgeInsets.fromLTRB(
          12,
          hasTopBanners ? 8 : topBarInset,
          12,
          0,
        ),
        child: StaleCacheBanner(
          error: error,
          lastSyncedAt: lastSyncedAt,
          retrying: loading,
          onRetry: loadFull,
        ),
      ),
      Expanded(child: feedRegion),
    ],
  );
}
