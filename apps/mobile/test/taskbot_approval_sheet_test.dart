import 'package:flutter/services.dart';
import 'dart:convert';
import 'dart:io';
import 'package:flutter/material.dart';
import 'package:flutter_test/flutter_test.dart';
import 'package:remote_vibecoding_mobile/models/auth_config.dart';
import 'package:remote_vibecoding_mobile/models/taskbot.dart';
import 'package:remote_vibecoding_mobile/screens/taskbot_detail_screen.dart';
import 'package:remote_vibecoding_mobile/services/relay_e2ee_http_client.dart';
import 'package:remote_vibecoding_mobile/theme/app_theme_factory.dart';
import 'package:remote_vibecoding_mobile/widgets/approval_bottom_sheet.dart';

class _LocalHttp extends HttpOverrides {}

void main() {
  setUp(() {
    TestDefaultBinaryMessengerBinding.instance.defaultBinaryMessenger
        .setMockMethodCallHandler(const MethodChannel('com.llfbandit.record/messages'), (_) async => null);
  });
  testWidgets('同名审批分开路由，关闭无操作，失败可重试，长命令可展开', (t) async {
    t.view.physicalSize = const Size(320, 730);
    t.view.devicePixelRatio = 1;
    addTearDown(t.view.resetPhysicalSize);
    addTearDown(t.view.resetDevicePixelRatio);
    final calls = <String>[];
    final server = (await t.runAsync(() async {
      HttpOverrides.runWithHttpOverrides(
        () => sharedRawGatewayHttpClient,
        _LocalHttp(),
      );
      final s = await HttpServer.bind(InternetAddress.loopbackIPv4, 0);
      s.listen((r) async {
        if (r.uri.path.contains('/approvals/')) {
          final body =
              jsonDecode(await utf8.decoder.bind(r).join())
                  as Map<String, dynamic>;
          calls.add('${r.uri.path}:${body['decision']}');
          if (calls.length == 1) r.response.statusCode = 500;
        }
        r.response.persistentConnection = false;
        r.response.headers.contentType = ContentType.json;
        r.response.write(
          calls.length == 1 ? '{"error":"failed","message":"暂时失败"}' : '{}',
        );
        await r.response.close();
      });
      return s;
    }))!;
    addTearDown(() => server.close(force: true));
    final command = 'echo ${'long-command ' * 200}';
    final config = AuthConfig(
      baseUrl: 'http://127.0.0.1:${server.port}',
      username: 'user',
      token: 'test',
    );
    await t.pumpWidget(
      MaterialApp(
        theme: AppThemeFactory.warmCharcoal(),
        home: TaskBotDetailScreen(
          config: config,
          bot: const TaskBotModel(id: 'bot', name: '助手'),
          fetchChat: (_) async => TaskBotPrimaryChatView(
            thread: TaskBotChatThread(
              id: 'thread',
              botId: 'bot',
              title: '测试',
              status: 'waiting_approval',
              pendingApproval: TaskBotPendingApproval(
                approvalId: 'same',
                sessionId: 's',
                summary: '会话请求',
                command: command,
              ),
            ),
            activeTasks: const [
              TaskBotActiveTask(
                id: 'job',
                title: '任务',
                status: 'waiting_approval',
                pendingApproval: TaskBotPendingApproval(
                  approvalId: 'same',
                  sessionId: 's',
                  summary: '任务请求',
                  command: 'git push',
                ),
              ),
            ],
          ),
        ),
      ),
    );
    Future<void> settle() async {
      await t.pump();
      await t.pump(const Duration(milliseconds: 450));
      await t.pump();
    }

    await settle();
    final bar = find.byKey(const ValueKey('taskbot-thread-approval-same'));
    expect(t.getSize(bar).height, lessThan(90));
    expect(find.text('会话请求'), findsNothing);
    await t.tap(bar);
    await settle();
    expect(
      t.getSize(find.byKey(const ValueKey('app-modal-sheet-surface'))).height,
      lessThanOrEqualTo(730 * .72 + .01),
    );
    expect(find.text('总是允许'), findsNothing);
    await t.ensureVisible(find.text('展开'));
    await t.tap(find.text('展开'));
    await settle();
    expect(
      t.widget<SelectableText>(find.byType(SelectableText).first).maxLines,
      isNull,
    );
    Navigator.of(t.element(find.byType(ApprovalBottomSheet))).pop();
    await settle();
    expect(calls, isEmpty);
    await t.tap(bar);
    await settle();
    await t.tap(find.byType(ActionChip));
    await settle();
    expect(find.text('任务请求'), findsOneWidget);
    expect(find.text('长按批准执行'), findsOneWidget);
    Future<void> submit(String label) async {
      await t.tap(find.text(label));
      await t.tap(find.text(label));
      for (int i = 0; i < 8; i++) {
        await t.runAsync(
          () => Future<void>.delayed(const Duration(milliseconds: 25)),
        );
        await t.pump();
      }
      await settle();
    }

    await submit('拒绝');
    expect(calls, ['/taskbots/bot/tasks/job/approvals/same:rejected']);
    expect(find.text('任务请求'), findsOneWidget);
    await submit('拒绝');
    expect(find.text('会话请求'), findsOneWidget);
    await submit('批准一次');
    expect(calls, [
      '/taskbots/bot/tasks/job/approvals/same:rejected',
      '/taskbots/bot/tasks/job/approvals/same:rejected',
      '/taskbots/bot/chat/approvals/same:approved',
    ]);
    expect(find.byType(ApprovalBottomSheet), findsNothing);
    await t.pumpWidget(const SizedBox.shrink());
    await t.pump(const Duration(seconds: 11));
  });
}
