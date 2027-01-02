import 'dart:async';
import 'dart:convert';
import 'dart:io';
import 'dart:math' as math;

import 'package:flutter/material.dart';
import 'package:launch_at_startup/launch_at_startup.dart';
import 'package:rcodex_ui_kit/rcodex_ui_kit.dart';
import 'package:screen_retriever/screen_retriever.dart';
import 'package:window_manager/window_manager.dart';

const desktopAppName = 'rCodex-f';

const desktopInitialSize = Size(1440, 900);
const desktopMinimumSize = Size(1024, 680);

Rect? restoreWindowBounds(Rect? saved, Iterable<Rect> workAreas) {
  if (saved == null || !saved.isFinite || saved.isEmpty) return null;
  Rect? best;
  var bestArea = 0.0;
  for (final area in workAreas) {
    if (!area.isFinite || area.isEmpty) continue;
    final overlap = area.intersect(saved);
    if (overlap.width < 48 || overlap.height < 40) continue;
    final overlapArea = overlap.width * overlap.height;
    if (overlapArea <= bestArea) continue;
    best = area;
    bestArea = overlapArea;
  }
  if (best == null) return null;
  final width = saved.width.clamp(
    1.0,
    best.width,
  ).toDouble();
  final height = saved.height.clamp(
    1.0,
    best.height,
  ).toDouble();
  return Rect.fromLTWH(
    saved.left
        .clamp(best.left, math.max(best.left, best.right - width))
        .toDouble(),
    saved.top
        .clamp(best.top, math.max(best.top, best.bottom - height))
        .toDouble(),
    width,
    height,
  );
}

final class DesktopWindow extends ChangeNotifier with WindowListener {
  DesktopWindow(this._storage);

  static const double minZoom = 0.80;
  static const double maxZoom = 1.30;
  static const double zoomStep = 0.10;

  final File _storage;
  Rect? _normalBounds;
  bool _maximized = false;
  bool _openAtLogin = false;
  bool _keepInTray = true;
  bool _foreground = true;
  bool _disposed = false;
  ThemeMode _theme = ThemeMode.system;
  DesktopAccent _accent = DesktopAccent.graphite;
  Color? _customColor;
  bool _soundEnabled = true;
  String _localeCode = 'zh';
  double _zoomFactor = 1.0;
  final Map<String, dynamic> _extraPrefs = {};
  Timer? _saveTimer;
  Future<void> _writeQueue = Future<void>.value();

  static const int maxPreferencesBytes = 64 * 1024;
  static const Set<String> _knownKeys = {
    'bounds',
    'maximized',
    'keepInTray',
    'theme',
    'accent',
    'customColor',
    'soundEnabled',
    'localeCode',
    'zoomFactor',
  };

  Object? readExtraPreference(String key) => _extraPrefs[key];

  void writeExtraPreference(String key, Object? value) {
    if (_knownKeys.contains(key)) return;
    if (value == null) {
      if (_extraPrefs.remove(key) != null) _changed();
      return;
    }
    _extraPrefs[key] = value;
    _changed();
  }

  VoidCallback? onCloseRequest;
  bool get openAtLogin => _openAtLogin;
  bool get keepInTray => _keepInTray;
  bool get foreground => _foreground;
  bool get maximized => _maximized;
  ThemeMode get theme => _theme;
  DesktopAccent get accent => _accent;
  Color? get customColor => _customColor;
  bool get soundEnabled => _soundEnabled;
  String get localeCode => _localeCode;
  double get zoomFactor => _zoomFactor;
  int get zoomPercent => (_zoomFactor * 100).round();

  Future<void> initialize() async {
    await windowManager.ensureInitialized();
    await windowManager.setPreventClose(true);
    await _readPreferences();
    final saved = _normalBounds;
    await windowManager.waitUntilReadyToShow(
      WindowOptions(
        title: desktopAppName,
        titleBarStyle: TitleBarStyle.hidden,
        size: desktopInitialSize,
        minimumSize: desktopMinimumSize,
        center: true,
      ),
    );
    if (saved != null) {
      try {
        final displays = await screenRetriever.getAllDisplays();
        final restored = restoreWindowBounds(saved, [
          for (final display in displays)
            if (display.visiblePosition != null)
              display.visiblePosition! & (display.visibleSize ?? display.size),
        ]);
        if (restored != null) await windowManager.setBounds(restored);
      } catch (_) {
        // 显示器拔出或不可读时保留主显示器上的默认位置。
      }
    }
    _normalBounds = await windowManager.getBounds();
    if (_maximized) await windowManager.maximize();
    windowManager.addListener(this);
    launchAtStartup.setup(
      appName: desktopAppName,
      appPath: Platform.resolvedExecutable,
    );
    try {
      _openAtLogin = await launchAtStartup.isEnabled();
    } catch (_) {
      _openAtLogin = false;
    }
  }

  Future<void> _readPreferences() async {
    try {
      if (await _storage.length() > maxPreferencesBytes) return;
      final json = jsonDecode(await _storage.readAsString());
      if (json is! Map<String, dynamic>) return;
      _extraPrefs.clear();
      for (final entry in json.entries) {
        if (!_knownKeys.contains(entry.key)) {
          _extraPrefs[entry.key] = entry.value;
        }
      }
      final geometry = json['bounds'];
      if (geometry is List &&
          geometry.length == 4 &&
          geometry.every((part) => part is num)) {
        final bounds = geometry
            .cast<num>()
            .map((part) => part.toDouble())
            .toList(growable: false);
        _normalBounds = Rect.fromLTWH(
          bounds[0],
          bounds[1],
          bounds[2],
          bounds[3],
        );
      }
      _maximized = json['maximized'] == true;
      _keepInTray = json['keepInTray'] != false;
      _theme = ThemeMode.values.firstWhere(
        (value) => value.name == json['theme'],
        orElse: () => ThemeMode.system,
      );
      _accent = DesktopAccent.values.firstWhere(
        (value) => value.name == json['accent'],
        orElse: () => DesktopAccent.graphite,
      );
      final customHex = json['customColor'];
      if (customHex is int) {
        _customColor = Color(customHex);
      }
      _soundEnabled = json['soundEnabled'] != false;
      final locale = json['localeCode'];
      if (locale == 'zh' || locale == 'en') {
        _localeCode = locale as String;
      }
      final rawZoom = json['zoomFactor'];
      if (rawZoom is num && rawZoom.isFinite) {
        _zoomFactor = _clampZoom(rawZoom.toDouble());
      }
    } on Object {
      // 损坏或不存在的偏好文件不阻断首次启动。
    }
  }

  Future<void> show() async {
    if (await windowManager.isMinimized()) await windowManager.restore();
    await windowManager.show();
    await windowManager.focus();
  }

  Future<void> hide() async {
    _setForeground(false);
    await windowManager.hide();
  }

  Future<void> toggleMaximized() async {
    if (await windowManager.isMaximized()) {
      await windowManager.unmaximize();
    } else {
      await windowManager.maximize();
    }
  }

  void setTheme(ThemeMode mode) {
    if (mode == _theme) return;
    _theme = mode;
    _changed();
  }

  void setAccent(DesktopAccent accent, {Color? customColor}) {
    if (accent == _accent &&
        (customColor == null || customColor == _customColor)) {
      return;
    }
    _accent = accent;
    if (customColor != null) _customColor = customColor;
    _changed();
  }

  void setSoundEnabled(bool enabled) {
    if (enabled == _soundEnabled) return;
    _soundEnabled = enabled;
    _changed();
  }

  void setLocaleCode(String code) {
    if ((code != 'zh' && code != 'en') || code == _localeCode) return;
    _localeCode = code;
    _changed();
  }

  static double _clampZoom(double value) {
    final clamped = value.clamp(minZoom, maxZoom);
    return (clamped * 100).round() / 100.0;
  }

  void setZoomFactor(double factor) {
    final next = _clampZoom(factor);
    if ((next - _zoomFactor).abs() < 0.005) return;
    _zoomFactor = next;
    _changed();
  }

  void zoomIn() => setZoomFactor(_zoomFactor + zoomStep);
  void zoomOut() => setZoomFactor(_zoomFactor - zoomStep);
  void resetZoom() => setZoomFactor(1.0);

  void setKeepInTray(bool keep) {
    _keepInTray = keep;
    _changed();
  }

  Future<bool> toggleOpenAtLogin() async {
    try {
      final changed = await (_openAtLogin
          ? launchAtStartup.disable()
          : launchAtStartup.enable());
      if (_disposed) return false;
      _openAtLogin = await launchAtStartup.isEnabled();
      if (!_disposed) notifyListeners();
      return changed;
    } catch (_) {
      return false;
    }
  }

  void _changed() {
    if (_disposed) return;
    notifyListeners();
    _queueSave();
  }

  void _queueSave() {
    _saveTimer?.cancel();
    _saveTimer = Timer(
      const Duration(milliseconds: 300),
      () => unawaited(flush()),
    );
  }

  Future<void> flush() {
    _saveTimer?.cancel();
    final bounds = _normalBounds;
    Map<String, dynamic> buildMap() => {
      ..._extraPrefs,
      if (bounds != null)
        'bounds': [bounds.left, bounds.top, bounds.width, bounds.height],
      'maximized': _maximized,
      'keepInTray': _keepInTray,
      'theme': _theme.name,
      'accent': _accent.name,
      if (_customColor != null) 'customColor': _customColor!.toARGB32(),
      'soundEnabled': _soundEnabled,
      'localeCode': _localeCode,
      'zoomFactor': _zoomFactor,
    };
    var encoded = jsonEncode(buildMap());
    // 超过 64KB 时优先裁剪可扩展草稿/历史，防止整个偏好文件超限导致重启被跳过。
    if (utf8.encode(encoded).length > maxPreferencesBytes) {
      _extraPrefs.remove('launcherDraftBySpace');
      encoded = jsonEncode(buildMap());
      if (utf8.encode(encoded).length > maxPreferencesBytes) {
        _extraPrefs.remove('launcherPrefsBySpace');
        encoded = jsonEncode(buildMap());
      }
    }
    final payload = encoded;
    return _writeQueue = _writeQueue.then((_) async {
      final temporary = File('${_storage.path}.tmp');
      try {
        await _storage.parent.create(recursive: true);
        await temporary.writeAsString(payload);
        await temporary.rename(_storage.path);
      } on FileSystemException {
        // 窗口位置写入失败不阻塞退出。
      }
    });
  }

  void _setForeground(bool foreground) {
    if (_disposed || _foreground == foreground) return;
    _foreground = foreground;
    notifyListeners();
  }

  Future<void> _rememberBounds() async {
    if (_disposed ||
        await windowManager.isMaximized() ||
        await windowManager.isMinimized() ||
        await windowManager.isFullScreen()) {
      return;
    }
    final bounds = await windowManager.getBounds();
    if (_disposed || _maximized) return;
    _normalBounds = bounds;
    _queueSave();
  }

  @override
  void onWindowClose() => onCloseRequest?.call();
  @override
  void onWindowFocus() => _setForeground(true);
  @override
  void onWindowBlur() => _setForeground(false);
  @override
  void onWindowMinimize() => _setForeground(false);
  @override
  void onWindowMoved() => unawaited(_rememberBounds());
  @override
  void onWindowResized() => unawaited(_rememberBounds());
  @override
  void onWindowMaximize() {
    _maximized = true;
    _changed();
  }

  @override
  void onWindowUnmaximize() {
    _maximized = false;
    _changed();
  }

  @override
  void dispose() {
    _disposed = true;
    _saveTimer?.cancel();
    windowManager.removeListener(this);
    super.dispose();
  }
}
