import 'dart:async';
import 'dart:convert';
import 'dart:io';

import 'package:remote_vibecoding_mobile/models/botgroup.dart';

class GroupRefreshFixture {
  GroupRefreshFixture(this.server, this.group) : groups = [group];

  final HttpServer server;
  final BotGroupModel group;
  int connections = 0;
  final sockets = <WebSocket>[];
  List<BotGroupModel> groups;
  int groupListRequests = 0;
  final bot = <String, dynamic>{
    'id': 'bot-a',
    'name': '助手',
    'provider': 'codex',
    'enabled': true,
  };
  final session = <String, dynamic>{
    'id': 'running-session',
    'provider': 'codex',
    'sessionType': 'development',
    'title': '运行中的成员会话',
    'workspacePath': '/fixture',
    'status': 'running',
    'createdAt': '2026-12-11T01:00:00Z',
    'lastUpdatedAt': '2026-12-11T01:00:00Z',
  };

  static Future<GroupRefreshFixture> start(BotGroupModel group) async {
    final fixture = GroupRefreshFixture(
      await HttpServer.bind(InternetAddress.loopbackIPv4, 0),
      group,
    );
    fixture.server.listen(fixture._handle);
    return fixture;
  }

  void send(String type, Map<String, dynamic> payload) {
    final event = jsonEncode({
      'type': type,
      'timestamp': '2026-12-11T01:01:00Z',
      'payload': payload,
    });
    for (final socket in sockets.toList()) {
      socket.add(event);
    }
  }

  Future<void> close() async {
    for (final socket in sockets.toList()) {
      unawaited(socket.close());
    }
    await server.close(force: true);
  }

  Future<void> _handle(HttpRequest request) async {
    if (WebSocketTransformer.isUpgradeRequest(request)) {
      final socket = await WebSocketTransformer.upgrade(request);
      connections++;
      sockets.add(socket);
      socket.listen((_) {}, onDone: () => sockets.remove(socket));
      return;
    }
    final path = request.uri.path;
    if (path.endsWith('/stream')) {
      request.response.statusCode = HttpStatus.noContent;
      await request.response.close();
      return;
    }
    if (path == '/botgroups') groupListRequests++;
    final body = switch (path) {
      '/taskbots' => {
        'bots': [bot],
      },
      '/taskbots/bot-a/chat' => {
        'bot': bot,
        'thread': {
          'id': 'thread',
          'title': '助手',
          'status': 'idle',
          'messages': [],
        },
        'messagePage': {'hasMore': false},
        'tasks': [],
        'shouldPoll': false,
      },
      '/botgroups' => {'groups': groups.map((item) => item.toJson()).toList()},
      '/botgroups/group-a/timeline' => {
        'group': group.toJson(),
        'latestSeq': 1,
        'hasMore': false,
        'messages': [
          {
            'id': 'group-message',
            'seq': 1,
            'groupId': group.id,
            'senderType': 'user',
            'senderName': '测试用户',
            'kind': 'message',
            'content': '群时间线测试消息',
          },
        ],
      },
      '/sessions' => {
        'items': request.uri.queryParameters['visibility'] == 'hidden'
            ? []
            : [session],
        'hasMore': false,
      },
      '/sessions/running-session' => {'session': session},
      _ => <String, dynamic>{},
    };
    request.response.persistentConnection = false;
    request.response.headers.contentType = ContentType.json;
    request.response.write(jsonEncode(body));
    await request.response.close();
  }
}
