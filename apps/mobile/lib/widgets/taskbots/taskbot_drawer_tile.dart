import '../session_window_shell.dart';
import 'package:flutter/material.dart';

import '../../l10n/app_text.dart';
import '../../models/taskbot.dart';

import '../../theme/app_contrast.dart';
import '../../theme/app_motion.dart';
import '../../theme/app_theme_tokens.dart';
import '../botgroups/botgroup_drawer_tile.dart';
import '../motion/agent_avatar_badge.dart';
import 'taskbot_avatar.dart';

/// 从工作区绝对路径中提取精简目录尾名，避免侧栏与列表卡片堆砌冗长路径。
String taskBotWorkspaceBasename(String? workspacePath) {
  final raw = workspacePath?.trim() ?? '';
  if (raw.isEmpty) return '';
  final normalized = raw.replaceAll('\\', '/').replaceAll(RegExp(r'/+$'), '');
  if (normalized.isEmpty) return raw;
  final idx = normalized.lastIndexOf('/');
  return idx >= 0 ? normalized.substring(idx + 1) : normalized;
}

/// 清洗 Markdown 与多余空白为单行预览纯文本。
String cleanTaskBotPreviewText(String raw) {
  var text = raw.trim();
  if (text.isEmpty) return '';
  text = text.replaceAll(RegExp(r'```[\s\S]*?```'), ' [代码] ');
  text = text.replaceAllMapped(
    RegExp(r'\[([^\]]+)\]\([^)]+\)'),
    (m) => m.group(1) ?? '',
  );
  text = text.replaceAll(RegExp(r'^#{1,6}\s*', multiLine: true), '');
  text = text.replaceAll(RegExp(r'[*_`~>]+'), '');
  text = text.replaceAll(RegExp(r'\s+'), ' ').trim();
  return text;
}

/// 智能体列表统一摘要提取（待确认 > 进行中实时摘要 > 最近消息预览 > 简介/模型 · 目录尾名）。
({String text, bool highlight, bool attention}) buildTaskBotListSubtitle(
  BuildContext context,
  TaskBotModel bot,
) {
  if (bot.needsAttention) {
    if (bot.stats.awaitingConfirmation == 0 &&
        bot.stats.pendingInputCount > 0) {
      final active = cleanTaskBotPreviewText(bot.activeSummary ?? '');
      return (
        text: active.isNotEmpty
            ? active
            : '${context.tr('待回答')}（${bot.stats.pendingInputCount}）',
        highlight: true,
        attention: true,
      );
    }
    final pendingSummary = cleanTaskBotPreviewText(
      bot.pendingConfirmSummary ?? '',
    );
    if (pendingSummary.isNotEmpty) {
      return (
        text: '${context.tr('待确认')}：$pendingSummary',
        highlight: true,
        attention: true,
      );
    }
    return (
      text: bot.stats.awaitingConfirmation > 1
          ? AppText.isCurrentEnglish
                ? '${bot.stats.awaitingConfirmation} items awaiting confirmation'
                : '有 ${bot.stats.awaitingConfirmation} 项待你确认'
          : context.tr('待你确认，点击查看'),
      highlight: true,
      attention: true,
    );
  }

  if (bot.isRunning || (bot.enabled && bot.runningChatCount > 0)) {
    final active = cleanTaskBotPreviewText(bot.activeSummary ?? '');
    return (
      text: active.isNotEmpty
          ? active
          : bot.heartbeatState?.running == true
          ? context.tr('正在巡检')
          : (bot.scheduleSummary?.runningCount ?? 0) > 0 ||
                bot.stats.runningScheduleCount > 0
          ? (AppText.isCurrentEnglish ? 'Running scheduled task…' : '正在执行定时任务…')
          : context.tr('正在处理中…'),
      highlight: true,
      attention: false,
    );
  }

  final preview = cleanTaskBotPreviewText(bot.lastMessagePreview ?? '');
  if (preview.isNotEmpty) {
    final text = bot.lastMessageRole == 'user'
        ? '${context.tr('你')}：$preview'
        : preview;
    return (text: text, highlight: false, attention: false);
  }

  final desc = cleanTaskBotPreviewText(bot.description);
  if (desc.isNotEmpty) {
    return (text: desc, highlight: false, attention: false);
  }

  final modelText = bot.model?.trim() ?? '';
  final dirName = taskBotWorkspaceBasename(bot.workspacePath);
  final fallback = [
    if (modelText.isNotEmpty) modelText,
    if (dirName.isNotEmpty) dirName,
  ].join(' · ');
  return (text: fallback, highlight: false, attention: false);
}

/// 智能体统一状态头像容器：
/// - 侧栏 36dp（角标偏移 -1）、列表页 44dp（角标偏移 0）；
/// - 互斥角标优先级：已停用降透明度不显角标 > 待确认（右上 10dp 琥珀点）> 进行中（右下 9dp 主色点）；
/// - 携带动态底色切边描边，防止浅/暗卡片与高亮态产生脏边。
class TaskBotAvatarStatusBox extends StatelessWidget {
  const TaskBotAvatarStatusBox({
    super.key,
    required this.bot,
    required this.cutoutColor,
    this.size = 36,
  });

  final TaskBotModel bot;
  final Color cutoutColor;
  final double size;

  @override
  Widget build(BuildContext context) {
    final tokens = context.appThemeTokens;
    final needsAttention = bot.needsAttention;
    final isBusy =
        (bot.isRunning || (bot.enabled && bot.runningChatCount > 0)) &&
        !needsAttention;
    final dotOffset = size <= 38 ? -1.0 : 0.0;

    Widget avatar = TaskBotAvatar(
      avatar: bot.avatar,
      size: size,
      stateKey: isBusy ? 'working' : null,
    );
    if (!bot.enabled) {
      avatar = Opacity(opacity: 0.48, child: avatar);
    }

    final presenceState = !bot.enabled
        ? AgentPresenceState.idle
        : needsAttention
        ? AgentPresenceState.error
        : isBusy
        ? AgentPresenceState.working
        : AgentPresenceState.idle;

    return SizedBox(
      width: size,
      height: size,
      child: Stack(
        clipBehavior: Clip.none,
        children: [
          Center(
            child: AgentAvatarBadge(
              size: size,
              state: presenceState,
              cutoutColor: cutoutColor,
              child: avatar,
            ),
          ),
          if (needsAttention)
            Positioned(
              top: dotOffset,
              right: dotOffset,
              child: Container(
                key: ValueKey('taskbot-avatar-attention-${bot.id}'),
                width: 10,
                height: 10,
                decoration: BoxDecoration(
                  color: tokens.warning,
                  shape: BoxShape.circle,
                  border: Border.all(color: cutoutColor, width: 1.5),
                ),
              ),
            )
          else if (isBusy)
            Positioned(
              bottom: dotOffset,
              right: dotOffset,
              child: Container(
                key: ValueKey('taskbot-avatar-busy-${bot.id}'),
                width: 9,
                height: 9,
                decoration: BoxDecoration(
                  color: tokens.primary,
                  shape: BoxShape.circle,
                  border: Border.all(color: cutoutColor, width: 1.5),
                ),
              ),
            ),
        ],
      ),
    );
  }
}

/// 侧栏「智能体」一级分区展开后的单行列表项（对标 BotGroupDrawerTile 信息层级与 Zero-Border 规范）。
class TaskBotDrawerTile extends StatelessWidget {
  const TaskBotDrawerTile({
    super.key,
    required this.bot,
    required this.onOpen,
    this.onLongPress,
    this.selected = false,
  });

  final TaskBotModel bot;
  final VoidCallback onOpen;
  final VoidCallback? onLongPress;
  final bool selected;

  @override
  Widget build(BuildContext context) {
    final tokens = context.appThemeTokens;
    final sub = buildTaskBotListSubtitle(context, bot);
    final timeLabel = formatBotGroupListClock(
      taskBotConsoleSortScoreMs(bot) > 0 ? bot.lastMessageAt : null,
    );
    final needsAttention = bot.needsAttention;
    final rail = SessionRailStyle.of(context);
    final railBg = rail?.background ?? tokens.drawerEnd;
    final cutoutColor = selected ? tokens.paper : railBg;
    final tile = tokens.drawerTile(selected, Colors.transparent);
    final badgeBackground = Color.alphaBlend(tokens.warningSoft, railBg);
    final badgeInk = readable(
      tokens.warningText,
      tokens.textPrimary,
      badgeBackground,
    );
    final subtitleColor = sub.attention
        ? readable(tokens.warningText, tokens.textPrimary, cutoutColor)
        : sub.highlight
        ? tokens.primary
        : tokens.textMuted;

    return Padding(
      padding: const EdgeInsets.only(bottom: 3),
      child: Semantics(
        selected: selected,
        child: AnimatedContainer(
          duration: AppMotion.resolve(context, AppMotion.standard),
          curve: AppMotion.stateCurve,
          decoration: tile,
          child: Material(
            key: ValueKey('drawer-taskbot-tile-${bot.id}'),
            color: Colors.transparent,
            borderRadius: tokens.drawerTileRadius,
            child: InkWell(
              borderRadius: tokens.drawerTileRadius,
              onTap: onOpen,
              onLongPress: onLongPress,
              child: ConstrainedBox(
                constraints: const BoxConstraints(minHeight: 48),
                child: Padding(
                  padding: const EdgeInsets.symmetric(
                    horizontal: 10,
                    vertical: 8.5,
                  ),
                  child: Row(
                    children: [
                      TaskBotAvatarStatusBox(
                        bot: bot,
                        size: 38,
                        cutoutColor: cutoutColor,
                      ),
                      const SizedBox(width: 12),
                      Expanded(
                        child: Column(
                          crossAxisAlignment: CrossAxisAlignment.start,
                          mainAxisSize: MainAxisSize.min,
                          children: [
                            Row(
                              children: [
                                Expanded(
                                  child: Row(
                                    children: [
                                      Flexible(
                                        child: Text(
                                          bot.name,
                                          maxLines: 1,
                                          overflow: TextOverflow.ellipsis,
                                          style: Theme.of(context)
                                              .textTheme
                                              .bodyMedium
                                              ?.copyWith(
                                                fontSize: 14,
                                                height: 1.28,
                                                color: bot.enabled
                                                    ? tokens.textPrimary
                                                    : tokens.textMuted,
                                                fontWeight: FontWeight.w600,
                                              ),
                                        ),
                                      ),
                                      if (bot.isPinned) ...[
                                        const SizedBox(width: 4),
                                        Icon(
                                          Icons.push_pin_rounded,
                                          size: 13,
                                          color: tokens.brandAccentText,
                                          semanticLabel: context.tr('已置顶智能体'),
                                        ),
                                      ],
                                      if (!bot.enabled) ...[
                                        const SizedBox(width: 6),
                                        Text(
                                          context.tr('已停用'),
                                          style: Theme.of(context)
                                              .textTheme
                                              .labelSmall
                                              ?.copyWith(
                                                fontSize: 11,
                                                fontWeight: FontWeight.w500,
                                                color: tokens.textMuted,
                                              ),
                                        ),
                                      ] else if (needsAttention) ...[
                                        const SizedBox(width: 6),
                                        Container(
                                          padding: const EdgeInsets.symmetric(
                                            horizontal: 6,
                                            vertical: 1.5,
                                          ),
                                          decoration: BoxDecoration(
                                            color: badgeBackground,
                                            borderRadius: BorderRadius.circular(
                                              999,
                                            ),
                                          ),
                                          child: Text(
                                            bot.stats.awaitingConfirmation > 0
                                                ? (bot.stats.awaitingConfirmation >
                                                          1
                                                      ? '${context.tr('待确认')} ${bot.stats.awaitingConfirmation}'
                                                      : context.tr('待确认'))
                                                : (bot.stats.pendingInputCount >
                                                          1
                                                      ? '${context.tr('待回答')} ${bot.stats.pendingInputCount}'
                                                      : context.tr('待回答')),
                                            style: Theme.of(context)
                                                .textTheme
                                                .labelSmall
                                                ?.copyWith(
                                                  fontSize: 10,
                                                  fontWeight: FontWeight.w700,
                                                  color: badgeInk,
                                                ),
                                          ),
                                        ),
                                      ],
                                    ],
                                  ),
                                ),
                                if (timeLabel.isNotEmpty) ...[
                                  const SizedBox(width: 6),
                                  Text(
                                    timeLabel,
                                    key: ValueKey(
                                      'drawer-taskbot-time-${bot.id}',
                                    ),
                                    style: Theme.of(context)
                                        .textTheme
                                        .labelSmall
                                        ?.copyWith(
                                          fontSize: 11,
                                          fontWeight: FontWeight.w500,
                                          color: tokens.textMuted,
                                          fontFeatures: const [
                                            FontFeature.tabularFigures(),
                                          ],
                                        ),
                                  ),
                                ],
                              ],
                            ),
                            if (sub.text.isNotEmpty)
                              Padding(
                                padding: const EdgeInsets.only(top: 2),
                                child: Text(
                                  sub.text,
                                  key: ValueKey(
                                    'drawer-taskbot-subtitle-${bot.id}',
                                  ),
                                  maxLines: 1,
                                  overflow: TextOverflow.ellipsis,
                                  style: Theme.of(context).textTheme.labelSmall
                                      ?.copyWith(
                                        fontSize: 12,
                                        height: 1.28,
                                        fontWeight:
                                            (sub.attention || sub.highlight)
                                            ? FontWeight.w500
                                            : FontWeight.w400,
                                        color: subtitleColor,
                                      ),
                                ),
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
    );
  }
}
