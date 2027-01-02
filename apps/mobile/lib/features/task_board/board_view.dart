import '../../widgets/app_icon_action.dart';
import '../../theme/app_contrast.dart';
import '../../theme/app_elevation_tokens.dart';
import '../../utils/app_haptics.dart';
import '../../widgets/mobile_sheet_controls.dart';
import '../../widgets/app_floating_app_bar.dart';
import '../../widgets/taskbots/taskbot_avatar.dart';
import '../../models/taskbot.dart';
import '../../theme/app_floating_style.dart';
import 'package:flutter/material.dart';
import '../../l10n/app_text.dart';
import '../../theme/app_theme_tokens.dart';
import '../../theme/app_layout_tokens.dart';
import '../../widgets/app_modal_bottom_sheet.dart';
import '../../widgets/app_toast.dart';
import '../side_chat/transport.dart';
import 'board.dart';
part 'board_cards.dart';
part 'board_detail.dart';
part 'interrupted_sheet.dart';
part 'interrupted_banner.dart';

Future<BoardJump?> openBoard(
  BuildContext context,
  MobileTransport net, {
  String? group,
}) async {
  if (group != null) {
    final result = await showAppModalBottomSheet<BoardJump>(
      fullWidth: true,
      context: context,
      isScrollControlled: true,
      useSafeArea: true,
      showDragHandle: true,
      backgroundColor: context.appThemeTokens.pageBackground,
      shape: const RoundedRectangleBorder(
        borderRadius: BorderRadius.vertical(
          top: Radius.circular(AppLayoutTokens.radiusSheet),
        ),
      ),
      builder: (ctx) => SizedBox(
        height: MediaQuery.sizeOf(ctx).height * .92 - 36,
        child: BoardView(net, group: group),
      ),
    );
    if (result == null || result.group.isNotEmpty || !context.mounted) {
      return result;
    }
  }
  if (!context.mounted) return null;
  return Navigator.push<BoardJump>(
    context,
    MaterialPageRoute(builder: (_) => BoardView(net)),
  );
}

class BoardView extends StatefulWidget {
  const BoardView(this.net, {super.key, this.group});
  final MobileTransport net;
  final String? group;
  @override
  State<BoardView> createState() => _BoardViewState();
}

class _BoardViewState extends State<BoardView> {
  late final board = Board(widget.net, group: widget.group)..load();
  @override
  void dispose() {
    board.dispose();
    super.dispose();
  }

  Future<void> details(BoardTask task) async {
    final result = await showAppModalBottomSheet<BoardJump>(
      context: context,
      isScrollControlled: true,
      maxHeightRatio: .85,
      showDragHandle: true,
      builder: (ctx) => TaskBotAvatarScope(
        config: widget.net.config,
        child: ListenableBuilder(
          listenable: board,
          builder: (ctx, _) => _details(ctx, task),
        ),
      ),
    );
    if (mounted && result != null) Navigator.pop(context, result);
  }

  Widget filters(BuildContext ctx) {
    final b = board, t = ctx.appThemeTokens;
    final locked = b.loading || b.saving;
    final c = SegmentColors(t);
    final groups = {
      '': ctx.tr('全部群'),
      for (final g in b.groups)
        if (label(g['groupId']).isNotEmpty)
          label(g['groupId']): label(g['name']),
    }.entries.toList();
    Widget segment(String key) {
      final active = b.range == key;
      return Expanded(
        child: Semantics(
          selected: active,
          button: true,
          child: GestureDetector(
            behavior: HitTestBehavior.opaque,
            onTap: locked ? null : () => b.load(span: key),
            child: Center(
              child: Container(
                height: 30,
                alignment: Alignment.center,
                decoration: active
                    ? BoxDecoration(
                        color: c.selected,
                        borderRadius: BorderRadius.circular(999),
                        boxShadow: [
                          BoxShadow(
                            color: t.shadow.withValues(
                              alpha: t.night ? .20 : .06,
                            ),
                            blurRadius: 4,
                            offset: const Offset(0, 1),
                          ),
                        ],
                      )
                    : null,
                child: Text(
                  ctx.tr(ranges[key]!),
                  maxLines: 1,
                  overflow: TextOverflow.ellipsis,
                  style: TextStyle(
                    fontSize: 12.5,
                    fontWeight: active ? FontWeight.w600 : FontWeight.w500,
                    color: active ? c.selectedInk : c.idleInk,
                  ),
                ),
              ),
            ),
          ),
        ),
      );
    }

    Widget status(String key) {
      final active = b.column == key;
      final (_, tone) = _tone(t, key);
      final ink = active ? c.selectedInk : c.idleInk;
      return Expanded(
        child: Semantics(
          button: true,
          selected: active,
          child: GestureDetector(
            behavior: HitTestBehavior.opaque,
            onTap: locked ? null : () => setState(() => b.column = key),
            child: SizedBox(
              height: 44,
              child: Center(
                child: Container(
                  height: 38,
                  padding: const EdgeInsets.symmetric(horizontal: 5),
                  decoration: BoxDecoration(
                    color: active ? c.selected : c.track,
                    borderRadius: BorderRadius.circular(12),
                    border: active
                        ? Border.all(
                            color: ink.withValues(alpha: .45),
                            width: 1.5,
                          )
                        : null,
                  ),
                  child: Row(
                    mainAxisAlignment: MainAxisAlignment.center,
                    spacing: 5,
                    children: [
                      dot(active ? ink : tone),
                      Flexible(
                        child: Text(
                          ctx.tr(columns[key]!),
                          maxLines: 1,
                          overflow: TextOverflow.ellipsis,
                          style: TextStyle(fontSize: 12, color: ink),
                        ),
                      ),
                      Text(
                        '${b.count(key)}',
                        style: TextStyle(
                          color: ink,
                          fontSize: 12.5,
                          fontWeight: FontWeight.w700,
                          fontFeatures: figures,
                        ),
                      ),
                    ],
                  ),
                ),
              ),
            ),
          ),
        ),
      );
    }

    return Column(
      children: [
        Row(
          spacing: 8,
          children: [
            Expanded(
              child: Stack(
                alignment: Alignment.center,
                children: [
                  Container(
                    height: 36,
                    decoration: BoxDecoration(
                      color: c.track,
                      borderRadius: BorderRadius.circular(999),
                    ),
                  ),
                  SizedBox(
                    height: 44,
                    child: Padding(
                      padding: const EdgeInsets.symmetric(horizontal: 3),
                      child: Row(children: ranges.keys.map(segment).toList()),
                    ),
                  ),
                ],
              ),
            ),
            roundKey(
              ctx.tr(b.includeIgnored ? '隐藏已忽略' : '显示已忽略'),
              b.includeIgnored
                  ? Icons.visibility_outlined
                  : Icons.visibility_off_outlined,
              b.includeIgnored ? t.primarySoft : t.surfaceSoft,
              b.includeIgnored ? t.primary : t.textMuted,
              locked ? null : () => b.load(ignored: !b.includeIgnored),
              size: 36,
            ),
          ],
        ),
        if (widget.group == null && groups.length > 2)
          SizedBox(
            height: 44,
            child: ListView.separated(
              scrollDirection: Axis.horizontal,
              itemCount: groups.length,
              separatorBuilder: (_, _) => const SizedBox(width: 6),
              itemBuilder: (ctx, i) {
                final e = groups[i], active = e.key == (b.group ?? '');
                return ConstrainedBox(
                  constraints: const BoxConstraints(maxWidth: 136),
                  child: SoftPill(
                    selected: active,
                    color: c.track,
                    onPressed: locked ? null : () => b.load(filter: e.key),
                    child: Text(
                      e.value,
                      style: TextStyle(
                        color: active ? c.selectedInk : c.idleInk,
                      ),
                    ),
                  ),
                );
              },
            ),
          ),
        Row(spacing: 8, children: columns.keys.take(3).map(status).toList()),
        if (b.includeIgnored)
          SoftPill(
            onPressed: () => setState(() => b.column = 'ignored'),
            selected: b.column == 'ignored',
            child: Text("${ctx.tr('已忽略')} ${b.count('ignored')}"),
          ),
        if (b.error != null)
          Row(
            children: [
              Expanded(child: Text(ctx.tr(b.error!))),
              AppIconAction(
                tooltip: ctx.tr('重试'),
                icon: Icons.refresh_rounded,
                onPressed: locked ? null : () => b.load(keep: true),
              ),
            ],
          ),
      ],
    );
  }

  @override
  Widget build(BuildContext context) => ListenableBuilder(
    listenable: board,
    builder: (context, _) {
      final t = context.appThemeTokens,
          b = board,
          single = widget.group != null,
          list = b.visible;
      final refresh = IconButton(
        tooltip: context.tr('刷新'),
        onPressed: b.loading ? null : () => b.load(keep: true),
        icon: b.loading && !MediaQuery.disableAnimationsOf(context)
            ? const SizedBox.square(
                dimension: 16,
                child: CircularProgressIndicator(strokeWidth: 2),
              )
            : Icon(Icons.refresh_rounded, size: 20, color: t.textSecondary),
      );
      final title = Text(context.tr('任务看板'), style: sheetTitle);
      final body = TaskBotAvatarScope(
        config: widget.net.config,
        child: RefreshIndicator(
          onRefresh: () => b.load(keep: true),
          child: CustomScrollView(
            physics: const AlwaysScrollableScrollPhysics(),
            slivers: [
              SliverPadding(
                padding: EdgeInsets.fromLTRB(
                  16,
                  single
                      ? 8
                      : MediaQuery.paddingOf(context).top +
                            AppFloatingStyle.toolbarHeight +
                            8,
                  16,
                  0,
                ),
                sliver: SliverToBoxAdapter(child: filters(context)),
              ),
              if (b.column == 'attention' && b.interrupted.items.isNotEmpty)
                _interruptedBanner(context, b, single),
              if (list.isEmpty && !b.loading && b.error == null)
                SliverFillRemaining(
                  hasScrollBody: false,
                  child: Center(
                    child: Padding(
                      padding: const EdgeInsets.symmetric(
                        vertical: 48,
                        horizontal: 32,
                      ),
                      child: Column(
                        mainAxisSize: MainAxisSize.min,
                        children: [
                          softBox(
                            t.surfaceSoft,
                            SizedBox.square(
                              dimension: 48,
                              child: Icon(
                                Icons.checklist_rounded,
                                size: 22,
                                color: t.textMuted,
                              ),
                            ),
                            radius: 24,
                          ),
                          const SizedBox(height: 12),
                          Text(
                            context.tr(
                              b.range == 'today' && b.tasks.isEmpty
                                  ? '今日暂无推进中的任务'
                                  : '暂无任务',
                            ),
                            textAlign: TextAlign.center,
                            style: const TextStyle(
                              fontSize: 15,
                              fontWeight: FontWeight.w600,
                            ),
                          ),
                          const SizedBox(height: 6),
                          Text(
                            context.tr('协作群派发或认领任务后将自动汇入此处'),
                            textAlign: TextAlign.center,
                            style: TextStyle(color: t.textMuted, fontSize: 13),
                          ),
                          if (b.range == 'today')
                            Padding(
                              padding: const EdgeInsets.only(top: 16),
                              child: SoftPill(
                                onPressed: () => b.load(span: '7d'),
                                child: Text(context.tr('查看近 7 天')),
                              ),
                            ),
                        ],
                      ),
                    ),
                  ),
                ),
              SliverPadding(
                padding: const EdgeInsets.fromLTRB(16, 0, 16, 16),
                sliver: SliverList.builder(
                  itemCount: list.length,
                  itemBuilder: (ctx, i) => _TaskCard(
                    list[i],
                    single,
                    b.loading ? null : () => details(list[i]),
                    () => Navigator.pop(context, list[i].jump()),
                  ),
                ),
              ),
              if (b.more[b.column] == true)
                SliverToBoxAdapter(
                  child: Center(
                    child: b.limit < 100
                        ? SoftPill(
                            onPressed: () => b.load(expand: true),
                            child: Text(context.tr('加载更多')),
                          )
                        : Text(context.tr('请缩小范围查看更多任务')),
                  ),
                ),
            ],
          ),
        ),
      );
      if (!single) {
        return Scaffold(
          extendBodyBehindAppBar: true,
          backgroundColor: t.pageBackground,
          appBar: AppFloatingAppBar(title: title, actions: [refresh]),
          body: SafeArea(top: false, child: body),
        );
      }
      final name = b.groups
          .where((g) => g['groupId'] == widget.group)
          .firstOrNull?['name'];
      return SafeArea(
        top: false,
        child: Column(
          children: [
            Padding(
              padding: const EdgeInsets.symmetric(horizontal: 16),
              child: Row(
                children: [
                  Expanded(
                    child: Column(
                      crossAxisAlignment: CrossAxisAlignment.start,
                      children: [
                        title,
                        if (name is String)
                          Text(
                            name,
                            maxLines: 1,
                            overflow: TextOverflow.ellipsis,
                            style: TextStyle(color: t.textMuted, fontSize: 12),
                          ),
                      ],
                    ),
                  ),
                  AppIconAction(
                    onPressed: () =>
                        Navigator.pop(context, (group: '', target: 0, root: 0)),
                    tooltip: context.tr('全局看板'),
                    icon: Icons.open_in_new_rounded,
                  ),
                  refresh,
                ],
              ),
            ),
            Expanded(child: body),
          ],
        ),
      );
    },
  );
}
