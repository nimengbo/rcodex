/// 用量分析强类型数据模型、按周期防竞态缓存控制器与 Console API 轻量封装。
library;

import 'dart:async';
import 'dart:convert';

import 'package:flutter/foundation.dart';
import 'package:rcodex_protocol/models/auth_config.dart';
import 'package:rcodex_protocol/services/gateway_endpoint.dart';

import '../../gateway/desktop_data.dart';

enum UsagePeriod {
  today('today', '今天'),
  sevenDays('7d', '7 天'),
  fourteenDays('14d', '14 天'),
  thirtyDays('30d', '30 天'),
  all('all', '全部');

  const UsagePeriod(this.wire, this.label);
  final String wire;
  final String label;
}

final class UsageTrendPoint {
  const UsageTrendPoint({
    required this.key,
    required this.label,
    required this.rawTokens,
    required this.effectiveTokens,
    this.inputTokens = 0,
    this.cachedInputTokens = 0,
    this.cacheHitRate,
  });

  factory UsageTrendPoint.fromJson(Map<String, dynamic> json) =>
      UsageTrendPoint(
        key: '${json['key'] ?? ''}',
        label: '${json['label'] ?? ''}',
        rawTokens: _asInt(json['rawTokens']),
        effectiveTokens: _asInt(json['effectiveTokens']),
        inputTokens: _asInt(json['inputTokens']),
        cachedInputTokens: _asInt(json['cachedInputTokens']),
        cacheHitRate: _asNullableDouble(json['cacheHitRate']),
      );

  final String key;
  final String label;
  final int rawTokens;
  final int effectiveTokens;
  final int inputTokens;
  final int cachedInputTokens;
  final double? cacheHitRate;
}

final class UsageDailyActivityPoint {
  const UsageDailyActivityPoint({
    required this.date,
    required this.rawTokens,
    required this.effectiveTokens,
    required this.sessionCount,
  });

  factory UsageDailyActivityPoint.fromJson(Map<String, dynamic> json) =>
      UsageDailyActivityPoint(
        date: '${json['date'] ?? ''}',
        rawTokens: _asInt(json['rawTokens']),
        effectiveTokens: _asInt(json['effectiveTokens']),
        sessionCount: _asInt(json['sessionCount']),
      );

  final String date;
  final int rawTokens;
  final int effectiveTokens;
  final int sessionCount;
}

final class UsageBreakdownRow {
  const UsageBreakdownRow({
    required this.id,
    required this.label,
    required this.sessionCount,
    required this.rawTokens,
    required this.effectiveTokens,
    required this.sharePercent,
  });

  factory UsageBreakdownRow.fromJson(Map<String, dynamic> json) =>
      UsageBreakdownRow(
        id: '${json['id'] ?? ''}',
        label: '${json['label'] ?? json['id'] ?? '未知'}',
        sessionCount: _asInt(json['sessionCount']),
        rawTokens: _asInt(json['rawTokens']),
        effectiveTokens: _asInt(json['effectiveTokens']),
        sharePercent: _asDouble(json['sharePercent']),
      );

  final String id;
  final String label;
  final int sessionCount;
  final int rawTokens;
  final int effectiveTokens;
  final double sharePercent;
}

final class UsageModelUnitPricing {
  const UsageModelUnitPricing({
    required this.canonicalId,
    required this.input,
    required this.output,
    this.cacheRead,
  });

  factory UsageModelUnitPricing.fromJson(Map<String, dynamic> json) =>
      UsageModelUnitPricing(
        canonicalId: '${json['canonicalId'] ?? ''}',
        input: _asDouble(json['input']),
        output: _asDouble(json['output']),
        cacheRead: _asNullableDouble(json['cacheRead']),
      );

  final String canonicalId;
  final double input;
  final double output;
  final double? cacheRead;
}

final class UsageRankingRow {
  const UsageRankingRow({
    required this.id,
    required this.label,
    required this.rawTokens,
    required this.effectiveTokens,
    this.count = 0,
    this.sublabel,
    this.inputTokens,
    this.cachedInputTokens,
    this.cacheHitRate,
    this.estimatedCostUsd,
    this.unitPricing,
  });

  factory UsageRankingRow.fromJson(Map<String, dynamic> json) {
    final rawPricing = json['unitPricing'];
    return UsageRankingRow(
      id: '${json['id'] ?? ''}',
      label: '${json['label'] ?? json['id'] ?? '未知'}',
      rawTokens: _asInt(json['rawTokens']),
      effectiveTokens: _asInt(json['effectiveTokens']),
      // 兼容 Gateway 真实字段 count/sublabel 与旧测试字段 sessionCount/subtitle
      count: _asInt(json['count'] ?? json['sessionCount']),
      sublabel: (json['sublabel'] ?? json['subtitle']) as String?,
      inputTokens: _asNullableInt(json['inputTokens']),
      cachedInputTokens: _asNullableInt(json['cachedInputTokens']),
      cacheHitRate: _asNullableDouble(json['cacheHitRate']),
      estimatedCostUsd: _asNullableDouble(json['estimatedCostUsd']),
      unitPricing: rawPricing is Map
          ? UsageModelUnitPricing.fromJson(rawPricing.cast<String, dynamic>())
          : null,
    );
  }

  final String id;
  final String label;
  final int rawTokens;
  final int effectiveTokens;
  final int count;
  final String? sublabel;
  final int? inputTokens;
  final int? cachedInputTokens;
  final double? cacheHitRate;
  final double? estimatedCostUsd;
  final UsageModelUnitPricing? unitPricing;

  int get sessionCount => count;
  String? get subtitle => sublabel;
}

final class UsageContextPressureRow {
  const UsageContextPressureRow({
    required this.sessionId,
    required this.title,
    this.workspacePath,
    required this.modelLabel,
    required this.totalTokens,
    required this.modelContextWindow,
    required this.usedPercent,
    this.tone = 'ok',
  });

  factory UsageContextPressureRow.fromJson(Map<String, dynamic> json) {
    // 兼容 Gateway 真实字段 modelLabel/totalTokens/modelContextWindow/usedPercent/tone
    final usedPercent = _asDouble(json['usedPercent'] ?? json['pressurePercent']);
    final rawTone = '${json['tone'] ?? ''}'.trim();
    final resolvedTone = rawTone.isNotEmpty
        ? rawTone
        : (usedPercent >= 85
              ? 'risk'
              : (usedPercent >= 65 ? 'attention' : 'ok'));
    final rawTitle = '${json['title'] ?? json['label'] ?? ''}'.trim();
    final sessionId = '${json['sessionId'] ?? json['id'] ?? ''}';
    return UsageContextPressureRow(
      sessionId: sessionId,
      title: rawTitle.isNotEmpty
          ? rawTitle
          : (sessionId.isNotEmpty ? sessionId : '未命名会话'),
      workspacePath: json['workspacePath'] as String?,
      modelLabel: '${json['modelLabel'] ?? json['model'] ?? ''}',
      totalTokens: _asInt(json['totalTokens'] ?? json['contextTokens']),
      modelContextWindow: _asInt(
        json['modelContextWindow'] ?? json['contextWindow'],
      ),
      usedPercent: usedPercent,
      tone: resolvedTone,
    );
  }

  final String sessionId;
  final String title;
  final String? workspacePath;
  final String modelLabel;
  final int totalTokens;
  final int modelContextWindow;
  final double usedPercent;
  final String tone;

  String get model => modelLabel;
  int get contextTokens => totalTokens;
  int get contextWindow => modelContextWindow;
  double get pressurePercent => usedPercent;
}

final class UsageTokenBreakdown {
  const UsageTokenBreakdown({
    this.rawTotalTokens = 0,
    this.effectiveTotalTokens = 0,
    this.inputTokens = 0,
    this.cachedInputTokens = 0,
    this.outputTokens = 0,
    this.reasoningOutputTokens = 0,
    this.cacheHitRate = 0,
    this.recent24hCacheHitRate,
    this.recent24hInputTokens,
    this.recent24hCachedInputTokens,
    this.primaryCacheHitRate,
    this.primaryCachedInputTokens,
    this.systemInputTokens,
  });

  factory UsageTokenBreakdown.fromJson(Map<String, dynamic> json) =>
      UsageTokenBreakdown(
        rawTotalTokens: _asInt(json['rawTotalTokens']),
        effectiveTotalTokens: _asInt(json['effectiveTotalTokens']),
        inputTokens: _asInt(json['inputTokens']),
        cachedInputTokens: _asInt(json['cachedInputTokens']),
        outputTokens: _asInt(json['outputTokens']),
        reasoningOutputTokens: _asInt(json['reasoningOutputTokens']),
        cacheHitRate: _asDouble(json['cacheHitRate']),
        recent24hCacheHitRate: _asNullableDouble(json['recent24hCacheHitRate']),
        recent24hInputTokens: _asNullableInt(json['recent24hInputTokens']),
        recent24hCachedInputTokens: _asNullableInt(
          json['recent24hCachedInputTokens'],
        ),
        primaryCacheHitRate: _asNullableDouble(json['primaryCacheHitRate']),
        primaryCachedInputTokens: _asNullableInt(
          json['primaryCachedInputTokens'],
        ),
        systemInputTokens: _asNullableInt(json['systemInputTokens']),
      );

  final int rawTotalTokens;
  final int effectiveTotalTokens;
  final int inputTokens;
  final int cachedInputTokens;
  final int outputTokens;
  final int reasoningOutputTokens;
  final double cacheHitRate;
  final double? recent24hCacheHitRate;
  final int? recent24hInputTokens;
  final int? recent24hCachedInputTokens;
  final double? primaryCacheHitRate;
  final int? primaryCachedInputTokens;
  final int? systemInputTokens;
}

final class UsageEstimatedCost {
  const UsageEstimatedCost({
    this.amount = 0,
    this.tokenBasis = '',
    this.pricingSource = 'fallback',
    this.cacheSavedAmount,
    this.matchedTokenPercent,
    this.pricingUpdatedAt,
  });

  factory UsageEstimatedCost.fromJson(Map<String, dynamic> json) =>
      UsageEstimatedCost(
        amount: _asDouble(json['amount']),
        tokenBasis: '${json['tokenBasis'] ?? ''}',
        pricingSource: '${json['pricingSource'] ?? 'fallback'}',
        cacheSavedAmount: _asNullableDouble(json['cacheSavedAmount']),
        matchedTokenPercent: _asNullableDouble(json['matchedTokenPercent']),
        pricingUpdatedAt: json['pricingUpdatedAt'] as String?,
      );

  final double amount;
  final String tokenBasis;
  final String pricingSource;
  final double? cacheSavedAmount;
  final double? matchedTokenPercent;
  final String? pricingUpdatedAt;
}

final class UsageAnalyticsModel {
  const UsageAnalyticsModel({
    required this.period,
    this.generatedAt,
    this.lifetimeRawTotalTokens = 0,
    this.tokenBreakdown = const UsageTokenBreakdown(),
    this.trend = const [],
    this.dailyActivity = const [],
    this.providerBreakdown = const [],
    this.sourceBreakdown = const [],
    this.modelRankings = const [],
    this.workspaceRankings = const [],
    this.providerRankings = const [],
    this.sessionRankings = const [],
    this.contextPressure = const [],
    this.estimatedCost = const UsageEstimatedCost(),
  });

  factory UsageAnalyticsModel.fromJson(Map<String, dynamic> json) {
    final rankings = (json['rankings'] as Map?)?.cast<String, dynamic>() ?? {};
    return UsageAnalyticsModel(
      period: '${json['period'] ?? '7d'}',
      generatedAt: json['generatedAt'] as String?,
      lifetimeRawTotalTokens: _asInt(json['lifetimeRawTotalTokens']),
      tokenBreakdown: json['tokenBreakdown'] is Map
          ? UsageTokenBreakdown.fromJson(
              (json['tokenBreakdown'] as Map).cast<String, dynamic>(),
            )
          : const UsageTokenBreakdown(),
      trend: _decodeList(json['trend'], UsageTrendPoint.fromJson),
      dailyActivity: _decodeList(
        json['dailyActivity'],
        UsageDailyActivityPoint.fromJson,
      ),
      providerBreakdown: _decodeList(
        json['providerBreakdown'],
        UsageBreakdownRow.fromJson,
      ).take(12).toList(growable: false),
      sourceBreakdown: _decodeList(
        json['sourceBreakdown'],
        UsageBreakdownRow.fromJson,
      ),
      modelRankings: _decodeList(
        rankings['models'],
        UsageRankingRow.fromJson,
      ).take(15).toList(growable: false),
      workspaceRankings: _decodeList(
        rankings['workspaces'],
        UsageRankingRow.fromJson,
      ).take(15).toList(growable: false),
      providerRankings: _decodeList(
        rankings['providers'],
        UsageRankingRow.fromJson,
      ).take(15).toList(growable: false),
      sessionRankings: _decodeList(
        rankings['sessions'],
        UsageRankingRow.fromJson,
      ).take(15).toList(growable: false),
      contextPressure: _decodeList(
        json['contextPressure'],
        UsageContextPressureRow.fromJson,
      ).take(20).toList(growable: false),
      estimatedCost: json['estimatedCost'] is Map
          ? UsageEstimatedCost.fromJson(
              (json['estimatedCost'] as Map).cast<String, dynamic>(),
            )
          : const UsageEstimatedCost(),
    );
  }

  final String period;
  final String? generatedAt;
  final int lifetimeRawTotalTokens;
  final UsageTokenBreakdown tokenBreakdown;
  final List<UsageTrendPoint> trend;
  final List<UsageDailyActivityPoint> dailyActivity;
  final List<UsageBreakdownRow> providerBreakdown;
  final List<UsageBreakdownRow> sourceBreakdown;
  final List<UsageRankingRow> modelRankings;
  final List<UsageRankingRow> workspaceRankings;
  final List<UsageRankingRow> providerRankings;
  final List<UsageRankingRow> sessionRankings;
  final List<UsageContextPressureRow> contextPressure;
  final UsageEstimatedCost estimatedCost;

  int get periodRawTokens =>
      trend.fold(0, (sum, p) => sum + (p.rawTokens > 0 ? p.rawTokens : 0));

  int get periodEffectiveTokens => trend.fold(
    0,
    (sum, p) => sum + (p.effectiveTokens > 0 ? p.effectiveTokens : 0),
  );

  int get periodSessions {
    if (sourceBreakdown.isNotEmpty) {
      return sourceBreakdown.fold(
        0,
        (sum, r) => sum + (r.sessionCount > 0 ? r.sessionCount : 0),
      );
    }
    return providerBreakdown.fold(
      0,
      (sum, r) => sum + (r.sessionCount > 0 ? r.sessionCount : 0),
    );
  }

  int get activeDaysCount => dailyActivity
      .where((d) => d.rawTokens > 0 || d.effectiveTokens > 0)
      .length;
}

/// 用量统计按周期键缓存（30s TTL）与 Epoch 防竞态控制器。
final class UsageAnalyticsController {
  UsageAnalyticsController(this.data);

  static const cacheTtl = Duration(seconds: 30);

  final DesktopData data;
  final Map<UsagePeriod, ({UsageAnalyticsModel data, DateTime at})> _cache = {};
  int _requestEpoch = 0;

  @visibleForTesting
  int get cachedPeriodCount => _cache.length;

  Future<({UsageAnalyticsModel? data, String? error, bool fromCurrentEpoch})>
  load(UsagePeriod targetPeriod, {bool force = false}) async {
    final cached = _cache[targetPeriod];
    if (!force &&
        cached != null &&
        DateTime.now().difference(cached.at) < cacheTtl) {
      _requestEpoch += 1;
      return (data: cached.data, error: null, fromCurrentEpoch: true);
    }

    final epoch = ++_requestEpoch;
    try {
      final json = await _usageHttpRequest(
        data,
        '/console-api/usage-analytics',
        query: {'period': targetPeriod.wire},
      );
      final parsed = UsageAnalyticsModel.fromJson(json);
      // 始终以请求发起时的 targetPeriod 为缓存键，避免切换周期后写串缓存。
      _cache[targetPeriod] = (data: parsed, at: DateTime.now());
      return (data: parsed, error: null, fromCurrentEpoch: epoch == _requestEpoch);
    } catch (err) {
      return (
        data: cached?.data,
        error: err.toString().replaceFirst('Exception: ', ''),
        fromCurrentEpoch: epoch == _requestEpoch,
      );
    }
  }

  UsageAnalyticsModel? peekCached(UsagePeriod period) => _cache[period]?.data;

  Future<int> refreshPricing() async {
    final json = await _usageHttpRequest(
      data,
      '/console-api/usage-pricing/refresh',
      method: 'POST',
      body: const <String, dynamic>{},
    );
    _cache.clear();
    return _asInt(json['modelCount']);
  }
}

bool isLoopbackGatewayEndpoint(AuthConfig endpoint) {
  final uri = Uri.tryParse(endpoint.baseUrl);
  final host = (uri?.host ?? '').toLowerCase();
  return host == '127.0.0.1' || host == 'localhost' || host == '::1';
}

Future<Map<String, dynamic>> _usageHttpRequest(
  DesktopData data,
  String path, {
  String method = 'GET',
  Map<String, String>? query,
  Map<String, dynamic>? body,
}) async {
  final client = data.api.environment.httpClient;
  final uri = GatewayEndpoint.buildHttpUri(
    data.endpoint,
    path,
    queryParameters: query,
  );
  final headers = <String, String>{
    'Accept': 'application/json',
    'Content-Type': 'application/json',
    if (data.endpoint.token.trim().isNotEmpty)
      'Authorization': 'Bearer ${data.endpoint.token.trim()}',
  };
  final response = await (switch (method) {
    'POST' => client.post(
      uri,
      headers: headers,
      body: jsonEncode(body ?? const <String, dynamic>{}),
    ),
    _ => client.get(uri, headers: headers),
  }).timeout(const Duration(seconds: 15));

  final raw = utf8.decode(response.bodyBytes);
  final decoded = raw.trim().isEmpty ? const <String, dynamic>{} : jsonDecode(raw);
  final map = decoded is Map
      ? decoded.cast<String, dynamic>()
      : <String, dynamic>{};
  if (response.statusCode < 200 || response.statusCode >= 300) {
    final message = map['error'] ?? map['message'] ?? 'HTTP ${response.statusCode}';
    throw Exception('$message');
  }
  return map;
}

String formatCompactTokens(int? n) {
  if (n == null || n <= 0) return '0';
  if (n >= 1000000000) return '${(n / 1000000000).toStringAsFixed(2)}B';
  if (n >= 1000000) return '${(n / 1000000).toStringAsFixed(2)}M';
  if (n >= 1000) return '${(n / 1000).toStringAsFixed(1)}K';
  return '$n';
}

String formatExactTokens(int? n) {
  if (n == null) return '0';
  final s = '$n';
  final buf = StringBuffer();
  for (var i = 0; i < s.length; i++) {
    if (i > 0 && (s.length - i) % 3 == 0) buf.write(',');
    buf.write(s[i]);
  }
  return buf.toString();
}

String formatUsd(double? amount) {
  if (amount == null || !amount.isFinite) return r'$0.00';
  return '\$${amount.toStringAsFixed(2)}';
}

String formatUnitRate(double? rate) {
  if (rate == null || !rate.isFinite || rate <= 0) return r'$0';
  final fixed = rate >= 1 ? rate.toStringAsFixed(2) : rate.toStringAsFixed(3);
  final trimmed = fixed.replaceFirst(RegExp(r'\.?0+$'), '');
  return '\$$trimmed';
}

String formatUsageClock(String? iso) {
  if (iso == null || iso.trim().isEmpty) return '';
  final dt = DateTime.tryParse(iso)?.toLocal();
  if (dt == null) return '';
  String two(int v) => v.toString().padLeft(2, '0');
  return '${two(dt.hour)}:${two(dt.minute)}:${two(dt.second)}';
}

int _asInt(Object? value) => switch (value) {
  int v => v,
  num v => v.round(),
  String v => int.tryParse(v) ?? 0,
  _ => 0,
};

int? _asNullableInt(Object? value) => switch (value) {
  int v => v,
  num v => v.round(),
  String v => int.tryParse(v),
  _ => null,
};

double _asDouble(Object? value) => switch (value) {
  double v => v,
  num v => v.toDouble(),
  String v => double.tryParse(v) ?? 0,
  _ => 0,
};

double? _asNullableDouble(Object? value) => switch (value) {
  double v => v,
  num v => v.toDouble(),
  String v => double.tryParse(v),
  _ => null,
};

List<T> _decodeList<T>(Object? raw, T Function(Map<String, dynamic>) fromJson) {
  if (raw is! List) return const [];
  return raw
      .whereType<Map>()
      .map((item) => fromJson(item.cast<String, dynamic>()))
      .toList(growable: false);
}
