import 'dart:convert';
import 'dart:io';

import 'package:rcodex_protocol/models/auth_config.dart';
import 'package:rcodex_protocol/models/taskbot.dart';
import 'package:rcodex_protocol/services/gateway_endpoint.dart';

typedef BotJson = Map<String, dynamic>;

const permissionLabels = {'ask': '每次询问', 'auto': '自动托管', 'full': '完全放行'};
const hookEvents = {
  'task.plan_ready': '方案待确认',
  'task.waiting_approval': '等待审批',
  'task.completed': '任务完成',
  'task.failed': '任务失败',
  'task.cancelled': '任务取消',
  'taskbot.test': '测试回调',
};

class BotSettings {
  BotSettings(BotJson json)
    : bot = TaskBotModel.fromJson(json),
      permission = permissionLabels.containsKey(json['permissionMode'])
          ? json['permissionMode'] as String
          : 'auto',
      hasSecret = json['hasWebhookSecret'] == true,
      tokenPrefix = json['hasHookToken'] == true
          ? json['hookTokenPrefix'] as String? ?? '已签发'
          : '未签发',
      webhook = json['webhook'] as BotJson? ?? const {};

  final TaskBotModel bot;
  final String permission;
  final bool hasSecret;
  final String tokenPrefix;
  final BotJson webhook;
  String get url => webhook['url'] as String? ?? '';
  bool get enabled => webhook['enabled'] == true;
  Set<String> get events =>
      (webhook['events'] as List? ?? hookEvents.keys.take(5).toList())
          .whereType<String>()
          .where(hookEvents.containsKey)
          .toSet();
}

BotJson webhookPatch({
  required bool enabled,
  required String url,
  required Set<String> events,
  required String secret,
  required bool clear,
}) {
  final address = url.trim();
  final uri = Uri.tryParse(address);
  if (enabled && address.isEmpty) throw const FormatException('请填写回调地址');
  if (address.isNotEmpty &&
      (uri == null ||
          !['http', 'https'].contains(uri.scheme) ||
          uri.host.isEmpty)) {
    throw const FormatException('请填写有效的 HTTP 或 HTTPS 回调地址');
  }
  final key = secret.trim();
  return {
    'webhook': {
      'enabled': enabled,
      'url': address,
      'events': events.where(hookEvents.containsKey).toList(),
    },
    if (key.isNotEmpty || clear)
      'webhookSecret': key.length > 256 ? key.substring(0, 256) : key,
  };
}

class BotSettingsApi {
  BotSettingsApi(this.endpoint, String id)
    : root = '/taskbots/${Uri.encodeComponent(id)}';
  final AuthConfig endpoint;
  final String root;
  Uri get hook => GatewayEndpoint.buildHttpUri(endpoint, '/hooks$root');

  Future<BotJson> _request(
    String method,
    String suffix, {
    BotJson? body,
    Map<String, String>? query,
  }) async {
    final uri = GatewayEndpoint.buildHttpUri(
      endpoint,
      '$root$suffix',
      queryParameters: query,
    );
    const timeout = Duration(seconds: 30);
    final client = HttpClient()..connectionTimeout = timeout;
    try {
      final request = await client.openUrl(method, uri).timeout(timeout);
      request.followRedirects = false;
      request.headers.contentType = ContentType.json;
      if (endpoint.token.isNotEmpty) {
        request.headers.set(
          HttpHeaders.authorizationHeader,
          'Bearer ${endpoint.token}',
        );
      }
      if (body != null) request.add(utf8.encode(jsonEncode(body)));
      final response = await request.close().timeout(timeout);
      final status = response.statusCode;
      final Object? result;
      try {
        final text = await response
            .transform(utf8.decoder)
            .join()
            .timeout(timeout);
        result = jsonDecode(text);
      } on FormatException {
        throw HttpException('智能体响应格式异常（HTTP $status）');
      }
      if (result is! BotJson) {
        throw HttpException('智能体响应格式异常（HTTP $status）');
      }
      if (status < 200 ||
          status >= 300 ||
          (result['ok'] == false && result['delivery'] == null)) {
        throw HttpException(
          result['message'] as String? ?? '智能体请求失败（${response.statusCode}）',
        );
      }
      return result;
    } finally {
      client.close(force: true);
    }
  }

  Future<BotSettings> fetch() async =>
      BotSettings((await _request('GET', ''))['bot'] as BotJson);
  Future<BotSettings> update(BotJson patch) async =>
      BotSettings((await _request('PUT', '', body: patch))['bot'] as BotJson);
  Future<void> delete() async {
    await _request('DELETE', '');
  }

  Future<(BotSettings, String)> rotate() async {
    final result = await _request('POST', '/hook-token/rotate', body: {});
    return (
      BotSettings(result['bot'] as BotJson),
      result['hookToken'] as String,
    );
  }

  Future<BotJson> test(String url) async =>
      (await _request(
            'POST',
            '/webhook/test',
            body: {if (url.trim().isNotEmpty) 'url': url.trim()},
          ))['delivery']
          as BotJson;
  Future<List<BotJson>> tasks() async {
    final page = await _request('GET', '/tasks', query: {'limit': '8'});
    return (page['items'] as List? ?? const [])
        .whereType<BotJson>()
        .take(8)
        .toList();
  }

  Future<BotJson> detail(String id) async =>
      (await _request('GET', '/tasks/${Uri.encodeComponent(id)}'))['task']
          as BotJson;
  Future<BotJson> replay(String id) async =>
      (await _request(
            'POST',
            '/tasks/${Uri.encodeComponent(id)}/webhook/replay',
            body: {},
          ))['delivery']
          as BotJson;
}
