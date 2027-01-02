import 'package:file_picker/file_picker.dart';
import 'package:flutter/material.dart';
import 'package:path/path.dart' as path;
import 'package:rcodex_protocol/services/gateway_api.dart';
import 'package:rcodex_ui_kit/rcodex_ui_kit.dart';

import '../../gateway/desktop_data.dart';
import 'session_draft_popover.dart';

String _name(String value) {
  final normalized = value.replaceAll('\\', '/');
  final name = path.posix.basename(normalized);
  return name.isEmpty ? value : name;
}

class SessionWorkspacePicker extends StatelessWidget {
  const SessionWorkspacePicker({
    super.key,
    required this.controller,
    required this.data,
    required this.selected,
    required this.recent,
    required this.onSelect,
    required this.onAssistant,
    required this.onClose,
    required this.missing,
  });
  final DesktopData data;
  final OverlayPortalController controller;
  final String selected;
  final List<String> recent;
  final ValueChanged<String> onSelect;
  final VoidCallback onAssistant, onClose;
  final bool missing;

  @override
  Widget build(BuildContext context) {
    final t = RcodexDesktopTokens.of(context);
    final danger = t.semantic(DesktopTone.danger);
    final color = missing
        ? danger.foreground
        : selected.isEmpty
        ? t.textMuted
        : t.textPrimary;
    return SessionDraftPopover(
      controller: controller,
      width: 448,
      onClose: onClose,
      trigger: (open) => ConstrainedBox(
        constraints: const BoxConstraints(maxWidth: 240),
        child: Material(
          color: missing ? danger.soft : Colors.transparent,
          borderRadius: BorderRadius.circular(8),
          child: DesktopButton(
            height: 28,
            tooltip: selected.isEmpty ? '选择工作目录' : selected,
            onPressed: open,
            child: Row(
              mainAxisSize: MainAxisSize.min,
              spacing: 6,
              children: [
                DesktopIcon(
                  selected.isEmpty
                      ? DesktopGlyph.folder
                      : DesktopGlyph.folderOpen,
                  size: 14,
                  color: color,
                ),
                Flexible(
                  child: Text(
                    selected.isEmpty ? '工作目录' : _name(selected),
                    maxLines: 1,
                    overflow: TextOverflow.ellipsis,
                    style: DesktopType.caption.copyWith(
                      fontSize: 12,
                      fontWeight: FontWeight.w500,
                      color: color,
                    ),
                  ),
                ),
                DesktopIcon(DesktopGlyph.chevronDown, size: 12, color: color),
              ],
            ),
          ),
        ),
      ),
      panel: (close) => _DirectoryPanel(picker: this, close: close),
    );
  }
}

class _DirectoryPanel extends StatefulWidget {
  const _DirectoryPanel({required this.picker, required this.close});
  final SessionWorkspacePicker picker;
  final VoidCallback close;
  @override
  State<_DirectoryPanel> createState() => _DirectoryPanelState();
}

class _DirectoryPanelState extends State<_DirectoryPanel> {
  SessionWorkspacePicker get picker => widget.picker;
  final _path = TextEditingController();
  List<String> _roots = const [];
  DirectoryListing? _listing;
  bool _failed = false;
  int _generation = 0;

  @override
  void initState() {
    super.initState();
    _path.text = picker.selected;
    _init();
  }

  Future<void> _init() async {
    final data = picker.data;
    try {
      final roots = await data.api.fetchWorkspaceRoots(data.endpoint);
      if (!mounted || _generation != 0) return;
      setState(() => _roots = roots.roots);
      if (_path.text.isEmpty) _path.text = roots.defaultRoot;
    } catch (_) {}
    if (mounted && _generation == 0 && _path.text.isNotEmpty) {
      await _browse(_path.text);
    }
  }

  Future<void> _browse(String value) async {
    final id = ++_generation;
    final data = picker.data;
    setState(() {
      _path.text = value.trim();
      _listing = null;
      _failed = false;
    });
    try {
      final result = await data.api.listDirectory(
        data.endpoint,
        _path.text,
        directoriesOnly: true,
      );
      if (mounted && id == _generation) setState(() => _listing = result);
    } catch (_) {
      if (mounted && id == _generation) setState(() => _failed = true);
    }
  }

  void _choose(String value) {
    widget.close();
    picker.onSelect(value.trim());
  }

  Future<void> _local() async {
    try {
      final result = await FilePicker.platform.getDirectoryPath();
      if (mounted && result != null) _choose(result);
    } catch (_) {
      if (mounted) setState(() => _failed = true);
    }
  }

  @override
  void dispose() {
    _path.dispose();
    super.dispose();
  }

  @override
  Widget build(BuildContext context) {
    final t = RcodexDesktopTokens.of(context);
    final parent = _listing?.parentPath;
    final folders =
        _listing?.entries.where((e) => e.isDirectory).toList() ?? [];
    return Padding(
      padding: const EdgeInsets.all(12),
      child: Column(
        mainAxisSize: MainAxisSize.min,
        crossAxisAlignment: CrossAxisAlignment.stretch,
        spacing: 8,
        children: [
          if (_roots.isNotEmpty)
            Wrap(
              spacing: 5,
              runSpacing: 4,
              children: [
                for (final root in _roots.take(6))
                  DesktopButton(
                    kind: DesktopButtonKind.secondary,
                    height: 24,
                    onPressed: () => _browse(root),
                    child: Text(
                      root,
                      style: DesktopType.code.copyWith(fontSize: 11),
                      overflow: TextOverflow.ellipsis,
                      maxLines: 1,
                    ),
                  ),
              ],
            ),
          Row(
            spacing: 4,
            children: [
              DesktopButton.icon(
                tooltip: '上一级',
                onPressed: parent == null ? null : () => _browse(parent),
                child: const DesktopIcon(DesktopGlyph.chevronLeft, size: 14),
              ),
              Expanded(
                child: TextField(
                  controller: _path,
                  autofocus: true,
                  style: DesktopType.code.copyWith(fontSize: 12),
                  decoration: const InputDecoration(
                    isDense: true,
                    hintText: '输入工作目录路径',
                  ),
                  onChanged: (_) {
                    setState(() {
                      _generation++;
                      _listing = null;
                      _failed = false;
                    });
                  },
                  onSubmitted: _browse,
                ),
              ),
              DesktopButton(
                onPressed: () => _browse(_path.text),
                child: const Text('跳转'),
              ),
              DesktopButton.icon(
                tooltip: '浏览本机目录',
                onPressed: _local,
                child: const DesktopIcon(DesktopGlyph.folderOpen, size: 14),
              ),
            ],
          ),
          if (_failed)
            Text(
              '无法浏览目录，请检查路径或访问权限。',
              style: DesktopType.caption.copyWith(
                color: t.semantic(DesktopTone.danger).foreground,
              ),
            ),
          if (folders.isNotEmpty)
            ConstrainedBox(
              constraints: BoxConstraints(
                maxHeight: MediaQuery.sizeOf(context).height * .23,
              ),
              child: ListView.builder(
                primary: false,
                shrinkWrap: true,
                itemCount: folders.length,
                itemBuilder: (context, i) {
                  final folder = folders[i];
                  return Row(
                    children: [
                      Expanded(
                        child: DesktopButton(
                          height: 28,
                          onPressed: () => _browse(folder.path),
                          child: Row(
                            spacing: 6,
                            children: [
                              const DesktopIcon(DesktopGlyph.folder, size: 14),
                              Flexible(
                                child: Text(
                                  folder.name,
                                  style: DesktopType.code.copyWith(
                                    fontSize: 12,
                                  ),
                                  maxLines: 1,
                                  overflow: TextOverflow.ellipsis,
                                ),
                              ),
                            ],
                          ),
                        ),
                      ),
                      DesktopButton(
                        height: 26,
                        onPressed: () => _choose(folder.path),
                        child: const Text('选择'),
                      ),
                    ],
                  );
                },
              ),
            ),
          Align(
            alignment: Alignment.centerRight,
            child: DesktopButton(
              height: 26,
              kind: DesktopButtonKind.primary,
              onPressed: _path.text.trim().isEmpty
                  ? null
                  : () => _choose(_path.text),
              child: const Text('选中当前目录'),
            ),
          ),
          if (picker.selected.isNotEmpty)
            DesktopSurface(
              elevation: DesktopElevation.well,
              radius: 8,
              padding: const EdgeInsets.only(left: 8),
              child: Row(
                children: [
                  Expanded(
                    child: Text(
                      picker.selected,
                      style: DesktopType.code,
                      maxLines: 1,
                      overflow: TextOverflow.ellipsis,
                    ),
                  ),
                  DesktopButton.icon(
                    tooltip: '清空工作目录',
                    onPressed: () => _choose(''),
                    child: const DesktopIcon(DesktopGlyph.close, size: 12),
                  ),
                ],
              ),
            ),
          if (picker.recent.isEmpty)
            DesktopSurface(
              elevation: DesktopElevation.well,
              radius: 8,
              padding: const EdgeInsets.all(10),
              child: Column(
                crossAxisAlignment: CrossAxisAlignment.start,
                spacing: 6,
                children: [
                  Text(
                    '暂无近期目录，可直接浏览选中目录或改用日常助手。',
                    style: DesktopType.caption.copyWith(color: t.textMuted),
                  ),
                  DesktopButton(
                    height: 26,
                    kind: DesktopButtonKind.secondary,
                    onPressed: () {
                      widget.close();
                      picker.onAssistant();
                    },
                    child: const Text('改用日常助手'),
                  ),
                ],
              ),
            )
          else ...[
            Text(
              '近期目录',
              style: DesktopType.micro.copyWith(
                fontWeight: FontWeight.w600,
                color: t.textMuted,
              ),
            ),
            Wrap(
              spacing: 6,
              runSpacing: 4,
              children: [
                for (final recent in picker.recent.take(6))
                  DesktopButton(
                    height: 26,
                    tooltip: recent,
                    kind: picker.selected == recent
                        ? DesktopButtonKind.secondary
                        : DesktopButtonKind.ghost,
                    onPressed: () => _choose(recent),
                    child: Row(
                      mainAxisSize: MainAxisSize.min,
                      spacing: 5,
                      children: [
                        const DesktopIcon(DesktopGlyph.folder, size: 12),
                        Flexible(
                          child: Text(
                            _name(recent),
                            maxLines: 1,
                            overflow: TextOverflow.ellipsis,
                          ),
                        ),
                      ],
                    ),
                  ),
              ],
            ),
          ],
        ],
      ),
    );
  }
}
