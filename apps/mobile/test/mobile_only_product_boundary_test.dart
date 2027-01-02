import 'dart:io';

import 'package:flutter_test/flutter_test.dart';

void main() {
  test('Flutter App 只保留 Android 和 iOS 产品边界', () {
    expect(Directory('android').existsSync(), isTrue);
    expect(Directory('ios').existsSync(), isTrue);

    expect(Directory('windows').existsSync(), isFalse);
    expect(Directory('macos').existsSync(), isFalse);
    expect(Directory('linux').existsSync(), isFalse);
    expect(Directory('lib/desktop').existsSync(), isFalse);
    expect(File('lib/app_entry.dart').existsSync(), isFalse);
    expect(
      File('test/desktop_message_content_test.dart').existsSync(),
      isFalse,
    );
  });

  test('桌面端、Console 和 ESP32 看板保持独立存在', () {
    expect(Directory('../../apps/desktop').existsSync(), isTrue);
    expect(
      Directory('../../services/gateway/src/console-assets').existsSync(),
      isTrue,
    );
    expect(Directory('../../clients/esp32-board').existsSync(), isTrue);
  });

  test('移动端状态和图标工具不再保留桌面专属分支', () {
    final storageSource = File(
      'lib/services/local_storage_service.dart',
    ).readAsStringSync();
    final metadataSource = File('.metadata').readAsStringSync();

    expect(storageSource, isNot(contains('DesktopProvider')));
    expect(storageSource, isNot(contains('DesktopPrompt')));
    expect(storageSource, isNot(contains('recent_workspace_paths')));
    expect(storageSource, isNot(contains('favorite_workspace_paths')));
    expect(metadataSource, isNot(contains('platform: windows')));
    expect(metadataSource, isNot(contains('platform: macos')));
    expect(metadataSource, isNot(contains('platform: linux')));

    // 公开快照不包含内网图标脚本，仅在脚本存在时校验其平台边界。
    final iconScript = File('../../scripts/generate_mobile_app_icons.py');
    if (iconScript.existsSync()) {
      final iconSource = iconScript.readAsStringSync();
      expect(iconSource, isNot(contains('Windows')));
      expect(iconSource, isNot(contains('WINDOWS_')));
    }
  });
}
