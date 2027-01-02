import 'dart:async';
import 'package:rcodex_protocol/models/botgroup.dart';
import 'dart:convert';

import 'package:http/http.dart' as http;
import 'package:http/testing.dart';
import 'package:rcodex_protocol/contracts/gateway_api_environment.dart';
import 'package:rcodex_protocol/models/auth_config.dart';
import 'package:rcodex_protocol/services/gateway_api.dart';
import 'package:rcodex_protocol/services/gateway_http_etag_cache.dart';
import 'package:test/test.dart';

const _config = AuthConfig(
  baseUrl: 'http://127.0.0.1:8787',
  username: 'abner',
  token: 'test-token',
);

final class _MockEnv extends GatewayApiEnvironment {
  _MockEnv(this.httpClient);

  @override
  final http.Client httpClient;

  @override
  final etagCache = GatewayHttpEtagCache();
}

http.Response _jsonResponse(Object body, [int statusCode = 200]) {
  return http.Response.bytes(
    utf8.encode(jsonEncode(body)),
    statusCode,
    headers: const {'content-type': 'application/json; charset=utf-8'},
  );
}

void main() {
  test('普通消息与拍板使用独立30秒预算，保留幂等键和旧端兼容', () async {
    final budgets = <Duration>[];
    final bodies = <Map<String, dynamic>>[];
    final api = GatewayApi(
      environment: _MockEnv(
        MockClient((req) async {
          final body = jsonDecode(req.body) as Map<String, dynamic>;
          bodies.add(body);
          return _jsonResponse({
            'userMessage': {'seq': 1, 'senderType': 'user', 'meta': body},
          });
        }),
      ),
    );
    expect(api.requestTimeout, const Duration(seconds: 12));
    await runZoned(
      () async {
        final result = await api.sendBotGroupMessage(
          _config,
          'g',
          content: 'hi',
          clientMessageId: 'cmsg_1234',
        );
        expect(result.userMessage!.clientMessageId, 'cmsg_1234');
        await api.sendBotGroupMessage(
          _config,
          'g',
          content: 'ignored',
          replyToAskId: 'ask',
          replyToAskSeq: 1,
          selection: const BotGroupSelection(
            BotGroupReview({
              'enabled': true,
              'revision': 1,
              'options': [
                {'optionIndex': 0, 'optionId': 'o'},
              ],
            }),
            0,
            ['同意'],
          ),
          clientMessageId: 'cmsg_5678',
        );
        final legacy = await api.sendBotGroupMessage(
          _config,
          'g',
          content: 'hi',
        );
        expect(legacy.userMessage!.clientMessageId, isNull);
      },
      zoneSpecification: ZoneSpecification(
        createTimer: (self, parent, zone, duration, callback) {
          budgets.add(duration);
          return parent.createTimer(zone, duration, callback);
        },
      ),
    );
    expect(budgets.where((d) => d.inSeconds == 30), hasLength(3));
    expect(budgets, isNot(contains(const Duration(seconds: 12))));
    expect(bodies.first['clientMessageId'], 'cmsg_1234');
    expect(bodies[1]['clientMessageId'], 'cmsg_5678');
    expect(bodies[1]['content'], '同意');
    expect(bodies[1]['optionId'], 'o');
    expect(bodies.last.containsKey('clientMessageId'), isFalse);
  });
}
