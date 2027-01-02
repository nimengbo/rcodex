part of 'unified_launcher_view.dart';

extension _UnifiedLauncherParts on _DesktopUnifiedLauncherViewState {
  KeyEventResult _handleKeyEvent(FocusNode _, KeyEvent event) {
    if (event is! KeyDownEvent) return KeyEventResult.ignored;
    if (_mentionOpen) {
      final candidates = _mentionCandidates();
      if (event.logicalKey == LogicalKeyboardKey.escape) {
        _closeMention();
        return KeyEventResult.handled;
      }
      if (event.logicalKey == LogicalKeyboardKey.arrowDown &&
          candidates.isNotEmpty) {
        _updateView(
          () => _mentionActiveIndex =
              (_mentionActiveIndex + 1) % candidates.length,
        );
        return KeyEventResult.handled;
      }
      if (event.logicalKey == LogicalKeyboardKey.arrowUp &&
          candidates.isNotEmpty) {
        _updateView(
          () => _mentionActiveIndex =
              (_mentionActiveIndex - 1 + candidates.length) % candidates.length,
        );
        return KeyEventResult.handled;
      }
      if (event.logicalKey == LogicalKeyboardKey.enter &&
          !HardwareKeyboard.instance.isShiftPressed &&
          candidates.isNotEmpty) {
        _insertMention(
          candidates[_mentionActiveIndex.clamp(0, candidates.length - 1)]
              .handle,
        );
        return KeyEventResult.handled;
      }
    }
    return KeyEventResult.ignored;
  }

  Widget _buildMentionPopup(
    RcodexDesktopTokens tokens,
    List<({String handle, String label})> items,
  ) => Padding(
    padding: const EdgeInsets.only(bottom: 6),
    child: DesktopSurface(
      elevation: DesktopElevation.l4,
      radius: DesktopRadius.xl,
      padding: const EdgeInsets.all(6),
      child: ConstrainedBox(
        constraints: const BoxConstraints(maxHeight: 200),
        child: ListView.builder(
          shrinkWrap: true,
          itemCount: items.length,
          itemBuilder: (_, idx) {
            final item = items[idx];
            final active = idx == _mentionActiveIndex;
            return InkWell(
              borderRadius: BorderRadius.circular(DesktopRadius.md),
              onTap: () => _insertMention(item.handle),
              child: Container(
                padding: const EdgeInsets.symmetric(
                  horizontal: 10,
                  vertical: 6,
                ),
                decoration: BoxDecoration(
                  color: active ? tokens.surfaceWell : Colors.transparent,
                  borderRadius: BorderRadius.circular(DesktopRadius.md),
                ),
                child: Text(
                  item.label,
                  style: DesktopType.caption.copyWith(
                    color: tokens.textPrimary,
                  ),
                ),
              ),
            );
          },
        ),
      ),
    ),
  );
}
