import 'dart:io';

import 'package:flutter_test/flutter_test.dart';
import 'session_screen_sources.dart';

void main() {
  test('新建草稿输入默认单行且保留原造型和八行扩展', () {
    final source = sessionsSourceCode();
    final composer = File('lib/features/sessions/ui/session_draft_input.dart')
        .readAsStringSync()
        .split('controller: controller,')
        .last
        .split('child: FilledButton(')
        .first;
    expect(composer, contains('minLines: 1,'));
    expect(
      composer.replaceAll(RegExp(r'\s+'), ''),
      contains(
        'maxLines:visibleHeight<460?2:elevated?(compact?2:3):8,',
      ),
    );
    expect(composer.replaceAll(RegExp(r'\s+'), ''), contains('textInputAction:enterToSend?TextInputAction.send:TextInputAction.newline,'));
    expect(composer, contains('hintMaxLines: 1,'));
    expect(composer, contains('compact ? 8 : 10,'));
    expect(composer, contains('height: compact ? 44 : 52,'));
    expect(source, contains('SessionCreationPane('));
  });

  test('SessionsScreen 统一调度初连重连刷新并接收详情状态回传', () {
    final screenSource = sessionsSourceCode();
    final paneSource = File(
      'lib/widgets/session_conversation_pane.dart',
    ).readAsStringSync();

    expect(
      File(
        'lib/features/sessions/state/session_home_feed.dart',
      ).readAsStringSync(),
      contains('_sessionRefreshScheduler.schedule(_loadSessionsInternal)'),
    );
    expect(
      screenSource,
      contains('_gatewaySocket.connectionState.listen((online)'),
    );
    expect(screenSource, contains('if (online && !wasConnected)'));
    expect(
      screenSource,
      contains('onSessionChanged: _shell.home.upsertSession'),
    );
    expect(paneSource, contains('onSessionChanged: onSessionChanged'));
    expect(screenSource, contains('_relayNoticeGraceTimer'));
    expect(screenSource, contains('milliseconds: 2200'));
    final connection = File('lib/features/sessions/state/sessions_connection.dart').readAsStringSync();
    expect(connection, contains('detailGatewaySocket.switchTunnelEndpoint(url)'));
    expect(connection, contains('gatewaySocket.switchTunnelEndpoint(url)'));
  });
}
