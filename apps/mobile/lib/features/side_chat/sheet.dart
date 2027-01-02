import '../../widgets/app_icon_action.dart';
import 'model_picker.dart';
import '../../widgets/side_chat_icon.dart';
import '../../models/taskbot.dart';
import '../../widgets/taskbots/taskbot_avatar.dart';
import '../../widgets/mobile_sheet_controls.dart';
import '../../shared/markdown/markdown_message_content_view.dart';
import 'dart:async';
import 'package:flutter/material.dart';
import 'package:flutter/services.dart';
import '../../theme/app_layout_tokens.dart';
import '../../theme/app_theme_tokens.dart';
import '../../widgets/app_modal_bottom_sheet.dart';
import '../../widgets/app_toast.dart';
import '../../utils/app_haptics.dart';
import '../../l10n/app_text.dart';
import 'session.dart';
import 'transport.dart';
part 'turn.dart';
part 'panel_parts.dart';
part 'menus.dart';

class SideHub extends ChangeNotifier {
  final sessions = <String, SideSession>{};
  String? target;
  Object? identity;
  bool visible = false;
  void bind(Object key) {
    if (key == identity) return;
    clear();
    identity = key;
  }

  void clear() {
    for (final s in sessions.values) {
      s.dispose();
    }
    sessions.clear();
    target = null;
  }

  @override
  void dispose() {
    clear();
    super.dispose();
  }

  bool get generating => sessions.values.any((s) => s.generating);
  Future<void> open(
    BuildContext context,
    MobileTransport net,
    Map<String, String> scope,
    Map<String, String> names,
    ValueChanged<String> carry, {
    Map<String, TaskBotAvatarConfig?> avatars = const {},
    Map<String, String> roles = const {},
    String? bot,
    String? message,
    int? seq,
    String excerpt = '',
    Set<String> busy = const {},
  }) async {
    if (visible || !context.mounted) return;
    if (names.isEmpty || bot != null && !names.containsKey(bot)) {
      AppToast.show(context, context.tr('暂无可用成员'));
      return;
    }
    visible = true;
    final key = identity;
    String? next = bot ?? target;
    try {
      do {
        final selected = names.containsKey(next) ? next! : names.keys.first;
        target = selected;
        final session = sessions.putIfAbsent(
          selected,
          () => SideSession(net, {
            ...scope,
            if (scope['scopeType'] == 'botgroup') 'targetBotId': selected,
          })..addListener(notifyListeners),
        );
        if (message != null || seq != null) {
          session.quote = {'quoteMessageId': ?message, 'quoteSeq': ?seq};
          session.excerpt = excerpt;
          message = null;
          seq = null;
        }
        unawaited(session.load(session.id));
        next = await showAppModalBottomSheet<String>(
          fullWidth: true,
          context: context,
          isScrollControlled: true,
          useSafeArea: true,
          enableDrag: false,
          backgroundColor: context.appThemeTokens.surface,
          shape: const RoundedRectangleBorder(
            borderRadius: BorderRadius.vertical(
              top: Radius.circular(AppLayoutTokens.radiusSheet),
            ),
          ),
          builder: (ctx) => TaskBotAvatarScope(
            config: net.config,
            child: _Panel(session, names, selected, busy, avatars, roles, (
              text,
            ) {
              if (key != identity || session.closed || !context.mounted) return;
              carry(text);
              AppHaptics.tick();
              AppToast.show(context, context.tr('已带入主输入框，确认后发送'));
            }),
          ),
        );
      } while (next != null && context.mounted && key == identity);
    } finally {
      visible = false;
    }
  }
}

class SideButton extends StatelessWidget {
  const SideButton(this.hub, this.open, {super.key});
  final SideHub hub;
  final VoidCallback open;
  @override
  Widget build(BuildContext context) => ListenableBuilder(
    listenable: hub,
    builder: (context, _) => IconButton(
      tooltip: context.tr('旁聊'),
      onPressed: open,
      icon: Badge(
        isLabelVisible: hub.generating,
        backgroundColor: context.appThemeTokens.primary,
        child: const SideChatIcon(size: 22),
      ),
    ),
  );
}

class _Panel extends StatefulWidget {
  const _Panel(
    this.s,
    this.names,
    this.selected,
    this.busy,
    this.avatars,
    this.roles,
    this.carry,
  );
  final Map<String, TaskBotAvatarConfig?> avatars;
  final Map<String, String> roles;
  final SideSession s;
  final Map<String, String> names;
  final String selected;
  final Set<String> busy;
  final ValueChanged<String> carry;
  @override
  State<_Panel> createState() => _PanelState();
}

class _PanelState extends State<_Panel> {
  SideSession get s => widget.s;
  Data? deleting;
  double extent = .74;
  bool resizing = false;
  final feed = ScrollController();
  @override
  void dispose() {
    feed.dispose();
    super.dispose();
  }

  void update(VoidCallback change) => setState(change);
  @override
  Widget build(BuildContext context) {
    final t = context.appThemeTokens;
    // 外壳已消费键盘高度，面板只根据原始视图判断是否需要展开。
    final view = View.of(context);
    final keyboard = view.viewInsets.bottom / view.devicePixelRatio;
    final compact = MediaQuery.sizeOf(context).height * .92 - keyboard < 350;
    return AnimatedFractionallySizedBox(
      duration: resizing || MediaQuery.disableAnimationsOf(context)
          ? Duration.zero
          : const Duration(milliseconds: 150),
      curve: Curves.easeOut,
      heightFactor: keyboard > 0 ? .92 : extent,
      child: ListenableBuilder(
        listenable: s,
        builder: (context, _) {
          if (s.closed) return const SizedBox.shrink();
          final name = widget.names[widget.selected]!;
          // 标题与成员名共用两行，拖拽区和点击区随系统字号同步增高。
          final scaler = MediaQuery.textScalerOf(context);
          final headerHeight =
              (scaler.scale(17) * 1.4 + scaler.scale(12) * 1.4 + 12)
                  .ceilToDouble()
                  .clamp(54.0, double.infinity);
          final waiting = s.busy || s.active != null;
          // 键盘和较大字号并存时允许整体滚动，确认条与输入舱不能互相挤压。
          final minimumHeight =
              (deleting != null
                  ? 365.0
                  : compact
                  ? 248.0
                  : 395.0) *
              MediaQuery.textScalerOf(context).scale(14) /
              14;
          return SafeArea(
            top: false,
            child: LayoutBuilder(
              builder: (context, box) => SingleChildScrollView(
                child: SizedBox(
                  height: box.maxHeight.clamp(minimumHeight, double.infinity),
                  child: Padding(
                    padding: const EdgeInsets.symmetric(horizontal: 12),
                    child: Column(
                      children: [
                        SizedBox(
                          height: 20 + headerHeight,
                          child: GestureDetector(
                            behavior: HitTestBehavior.opaque,
                            onVerticalDragStart: (_) =>
                                setState(() => resizing = true),
                            onVerticalDragCancel: () =>
                                setState(() => resizing = false),
                            onVerticalDragUpdate: (event) {
                              if (keyboard > 0 || box.maxHeight <= 0) return;
                              setState(() {
                                extent =
                                    (extent *
                                            (1 -
                                                event.delta.dy / box.maxHeight))
                                        .clamp(.48, .92);
                              });
                            },
                            onVerticalDragEnd: (_) {
                              setState(() {
                                resizing = false;
                                if (keyboard == 0 &&
                                    !MediaQuery.disableAnimationsOf(context)) {
                                  extent = extent < .61
                                      ? .48
                                      : extent < .83
                                      ? .74
                                      : .92;
                                }
                              });
                            },
                            child: Column(
                              children: [
                                Center(
                                  child: Container(
                                    height: 4,
                                    width: 36,
                                    margin: const EdgeInsets.symmetric(
                                      vertical: 8,
                                    ),
                                    decoration: BoxDecoration(
                                      color: t.border,
                                      borderRadius: BorderRadius.circular(8),
                                    ),
                                  ),
                                ),
                                SizedBox(
                                  height: headerHeight,
                                  child: Row(
                                    children: [
                                      botFace(
                                        context,
                                        widget.selected,
                                        30,
                                        direct: widget.avatars[widget.selected],
                                      ),
                                      const SizedBox(width: 8),
                                      Expanded(
                                        child: softBox(
                                          t.surface,
                                          SizedBox(
                                            height: headerHeight - 12,
                                            child: Column(
                                              mainAxisAlignment:
                                                  MainAxisAlignment.center,
                                              crossAxisAlignment:
                                                  CrossAxisAlignment.start,
                                              children: [
                                                Text(
                                                  context.tr('旁聊'),
                                                  maxLines: 1,
                                                  overflow:
                                                      TextOverflow.ellipsis,
                                                  style: sheetTitle.copyWith(
                                                    height: 1.4,
                                                  ),
                                                ),
                                                Flexible(
                                                  child: Text(
                                                    '$name${widget.busy.contains(widget.selected) ? ' · ${context.tr('忙碌')}' : ''}${widget.names.length > 1 ? ' ▾' : ''}',
                                                    maxLines: 1,
                                                    overflow:
                                                        TextOverflow.ellipsis,
                                                    style: TextStyle(
                                                      fontSize: 12,
                                                      height: 1.4,
                                                      color: t.textMuted,
                                                    ),
                                                  ),
                                                ),
                                              ],
                                            ),
                                          ),
                                          flat: true,
                                          padding: const EdgeInsets.symmetric(
                                            horizontal: 12,
                                            vertical: 6,
                                          ),
                                          tap:
                                              widget.names.length > 1 && !s.busy
                                              ? member
                                              : null,
                                        ),
                                      ),
                                      IconButton(
                                        onPressed: s.busy ? null : history,
                                        tooltip: context.tr('历史旁聊'),
                                        icon: const Icon(Icons.history),
                                      ),
                                      IconButton(
                                        onPressed: () => Navigator.pop(context),
                                        tooltip: context.tr('收起'),
                                        icon: const Icon(Icons.close),
                                      ),
                                    ],
                                  ),
                                ),
                              ],
                            ),
                          ),
                        ),
                        if (s.busy)
                          LinearProgressIndicator(
                            minHeight: 2,
                            value: MediaQuery.disableAnimationsOf(context)
                                ? 1
                                : null,
                          ),
                        if (deleting != null || s.error != null || !compact)
                          status(context, t),
                        Expanded(
                          child: s.turns.isEmpty
                              ? emptyChat(context, t)
                              : ListView.builder(
                                  controller: feed,
                                  reverse: true,
                                  itemCount:
                                      s.turns.length +
                                      (s.thread['hasMore'] == true ? 1 : 0),
                                  itemBuilder: (ctx, i) {
                                    if (i == s.turns.length) {
                                      return SoftPill(
                                        onPressed: s.busy ? null : s.earlier,
                                        child: Text(ctx.tr('加载更早旁聊')),
                                      );
                                    }
                                    final turn =
                                        s.turns[s.turns.length - i - 1];
                                    return _Turn(
                                      key: ValueKey(turn['turnId']),
                                      turn: turn,
                                      carry: widget.carry,
                                      retry: waiting || s.old
                                          ? null
                                          : () => s.draft.text =
                                                turn['prompt'] as String,
                                    );
                                  },
                                ),
                        ),
                        if (s.old) ...[
                          Padding(
                            padding: const EdgeInsets.symmetric(vertical: 8),
                            child: Text(
                              context.tr('旧项目旁聊，仅供回看'),
                              style: TextStyle(
                                fontSize: 12,
                                color: t.textMuted,
                              ),
                            ),
                          ),
                          SoftPill(
                            primary: true,
                            onPressed: s.busy ? null : s.create,
                            child: Text(context.tr('新建当前项目旁聊')),
                          ),
                        ] else ...[
                          if (s.quote.isNotEmpty && !compact)
                            softBox(
                              t.surfaceWell,
                              Row(
                                children: [
                                  Icon(
                                    Icons.format_quote_rounded,
                                    size: 15,
                                    color: t.textMuted,
                                  ),
                                  const SizedBox(width: 6),
                                  Expanded(
                                    child: Text(
                                      s.excerpt,
                                      maxLines: 1,
                                      overflow: TextOverflow.ellipsis,
                                    ),
                                  ),
                                  IconButton(
                                    onPressed: () =>
                                        setState(() => s.quote = {}),
                                    icon: const Icon(Icons.close),
                                  ),
                                ],
                              ),
                              radius: 10,
                              padding: const EdgeInsets.only(
                                left: 10,
                                right: 2,
                              ),
                            ),
                          composer(t, name, compact, waiting, keyboard),
                        ],
                      ],
                    ),
                  ),
                ),
              ),
            ),
          );
        },
      ),
    );
  }
}
