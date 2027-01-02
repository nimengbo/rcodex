part of 'gateway_api.dart';

typedef FileSnapshot = ({List<int> bytes, String etag, String contentType});

abstract interface class GatewayFileCache {
  Future<FileSnapshot?> read();
  Future<void> write(List<int> bytes, String etag, String contentType);
  Future<void> store(File file, String etag, String contentType);
}

abstract class _GatewayApiBase {
  GatewayFileCache? fileCache(
    AuthConfig config,
    String? namespaceId,
    bool group,
    String target,
    String? scope,
    String path,
  ) => null;

  const _GatewayApiBase({
    this.providerId,
    this.resolver = const DirectGatewayTransportResolver(),
    this.connectionPathTracker,
    this.connectionQuality,
    this.environment = const GatewayApiEnvironment(),
    Duration? requestTimeout,
    Duration? sessionStartupTimeout,
    this.sessionImportPollInterval = const Duration(milliseconds: 500),
  }) : requestTimeout = requestTimeout ?? const Duration(seconds: 12),
       sessionStartupTimeout =
           sessionStartupTimeout ??
           requestTimeout ??
           const Duration(seconds: 75);

  final String? providerId;

  final GatewayTransportResolver resolver;
  final GatewayConnectionPathSink? connectionPathTracker;
  final GatewayConnectionQualitySink? connectionQuality;
  final GatewayApiEnvironment environment;
  http.Client get _gatewayHttpClient => environment.httpClient;
  GatewayConnectionQualitySink? get _quality =>
      connectionQuality ?? environment.qualitySink;
  final Duration requestTimeout;
  // Gateway 启动默认允许 60 秒，提交单独留出传输余量；普通读取不延长。
  // 显式通用超时继续作为启动超时的回退，兼容测试和调用方已有配置。
  final Duration sessionStartupTimeout;
  final Duration sessionImportPollInterval;

  GatewayConnectionPathSink? get _pathTracker =>
      connectionPathTracker ?? environment.pathSink;

  Map<String, String> _headers(AuthConfig config) {
    return {
      'X-Rcodex-Provider-Id': ?providerId,
      'Authorization': 'Bearer ${config.token}',
      'Content-Type': 'application/json',
    };
  }

  Map<String, String> _authHeaders(AuthConfig config) {
    return {'Authorization': 'Bearer ${config.token}'};
  }

  /// 对支持弱 ETag 的只读 JSON 接口统一附加 If-None-Match；命中 304 直接复用本地响应字节。
  Future<http.Response> _getWithEtagCache(
    AuthConfig config,
    String path, {
    Map<String, String>? queryParameters,
    bool persist = false,
    Duration? timeout,
    bool retryPrimaryOnFailure = true,
  }) async {
    final normalizedQuery = queryParameters == null || queryParameters.isEmpty
        ? null
        : queryParameters;
    final previewUri = GatewayEndpoint.buildHttpUri(
      config,
      path,
      queryParameters: normalizedQuery,
    );
    final cacheKey = GatewayHttpEtagCache.buildKey(
      baseUrl: config.baseUrl,
      path: previewUri.path,
      query: previewUri.query,
      providerId: providerId,
    );
    final cached = await environment.etagCache.get(
      cacheKey,
      checkDisk: persist,
    );
    final response = await _withResolvedConfig(config, (effectiveConfig) {
      final uri = GatewayEndpoint.buildHttpUri(
        effectiveConfig,
        path,
        queryParameters: normalizedQuery,
      );
      final headers = {
        ..._headers(effectiveConfig),
        if (cached != null && cached.etag.isNotEmpty)
          'If-None-Match': cached.etag,
      };
      return _gatewayHttpClient.get(uri, headers: headers);
    }, retryPrimaryOnFailure: retryPrimaryOnFailure, timeout: timeout);
    if (response.statusCode == 304 && cached != null) {
      final mergedHeaders = <String, String>{
        'content-type': 'application/json; charset=utf-8',
        ...cached.headers,
        ...response.headers,
      };
      return http.Response.bytes(
        cached.bodyBytes,
        200,
        request: response.request,
        headers: mergedHeaders,
      );
    }
    if (response.statusCode == 200) {
      final etag = response.headers['etag']?.trim() ?? '';
      if (etag.isNotEmpty) {
        await environment.etagCache.put(
          cacheKey,
          GatewayHttpEtagEntry(
            etag: etag,
            bodyBytes: response.bodyBytes,
            headers: Map<String, String>.unmodifiable(response.headers),
          ),
          persist: persist,
        );
      }
    }
    return response;
  }

  Map<String, dynamic>? _tryDecodeJsonObject(String body) {
    final trimmed = body.trim();
    if (trimmed.isEmpty ||
        (!trimmed.startsWith('{') && !trimmed.startsWith('['))) {
      return null;
    }

    try {
      final decoded = jsonDecode(trimmed);
      return decoded is Map<String, dynamic> ? decoded : null;
    } catch (_) {
      return null;
    }
  }

  String _friendlyErrorMessage(http.Response response, String fallback) {
    final json = _tryDecodeJsonObject(response.body);
    final message = json?['message']?.toString();
    final errorCode = json?['error']?.toString();
    if (message != null && message.trim().isNotEmpty) {
      final localize =
          errorCode?.startsWith('taskbot_') == true ||
          errorCode == 'botgroup_no_available_member' ||
          errorCode == 'workspace_not_allowed';
      return localize ? ProtocolText.current(message) : message;
    }

    switch (errorCode) {
      case 'not_found':
        return ProtocolText.current(
          '网关接口不存在，请检查网关地址只填写到域名或端口，不要带 /auth/login 等额外路径。',
        );
      case 'session_not_found':
        return ProtocolText.current('会话不存在，可能已经被清理或重启后丢失。建议返回首页刷新后重新打开。');
      case 'approval_not_found':
        return ProtocolText.current('授权请求不存在，可能已被处理或重置。建议先刷新当前会话状态。');
      case 'input_request_not_found':
        return ProtocolText.current('选择项请求不存在，可能已被处理或重置。建议先刷新当前会话状态。');
      case 'schedule_draft_expired':
        return ProtocolText.current('草稿已过期，请让助手重新生成。');
      case 'schedule_version_conflict':
        return ProtocolText.current('任务已被修改，请重新生成操作草稿。');
      case 'schedule_draft_not_pending':
        return ProtocolText.current('草稿状态已变化，请刷新后查看。');
      case 'schedule_provider_required':
      case 'schedule_provider_unavailable':
        return ProtocolText.current('请选择可用的 Provider。');
      case 'schedule_model_required':
      case 'schedule_model_unavailable':
        return ProtocolText.current('请选择该 Provider 下的可用模型。');
      case 'schedule_notification_channel_required':
      case 'schedule_notification_channel_unavailable':
      case 'schedule_notification_mode_conflict':
        return ProtocolText.current('请检查通知渠道的连接和接收人，或选择仅在会话中显示。');
      case 'schedule_reasoning_effort_unsupported':
      case 'schedule_service_tier_unsupported':
        return ProtocolText.current('模型能力已变化，请重新选择模型后保存。');
      case 'schedule_draft_token_invalid':
      case 'schedule_draft_token_required':
        return ProtocolText.current('任务确认信息已失效，请刷新会话后重试。');
      case 'provider_in_use':
        return ProtocolText.current('仍有可继续的会话正在使用这个 Provider，请先保留该配置。');
    }

    switch (response.statusCode) {
      case 401:
        return ProtocolText.current('登录已失效，请重新登录后再试。');
      case 404:
        return ProtocolText.current('请求的内容不存在，可能已经被删除或重启后丢失。建议返回上一页刷新。');
      case 409:
        return ProtocolText.current('当前会话暂时不能继续操作，请先处理完正在进行的任务或等待本轮执行结束。');
      case 500:
        return ProtocolText.current('网关内部出错，请稍后重试；如果持续出现，请重启网关服务后再试。');
      case 502:
      case 503:
      case 504:
        return ProtocolText.current('网关暂时不可用，可能正在重启或连接异常。请稍后重试，或先确认远端服务已经启动。');
      default:
        return ProtocolText.current(fallback);
    }
  }

  Future<T> _withResolvedConfig<T>(
    AuthConfig config,
    Future<T> Function(AuthConfig effectiveConfig) action, {
    bool retryPrimaryOnFailure = true,
    Duration? timeout,
  }) async {
    final AuthConfig effectiveConfig;
    try {
      effectiveConfig = await resolver.resolve(config);
    } catch (_) {
      _quality?.recordTransportFailure(config);
      rethrow;
    }
    try {
      final result = await _performTrackedRequest(
        config,
        effectiveConfig,
        action,
        timeout,
      );
      _pathTracker?.reportSuccess(
        original: config,
        effective: effectiveConfig,
        isP2pDirect: resolver.isP2pDirectConfig(config, effectiveConfig),
      );
      return result;
    } catch (_) {
      resolver.reportSelectedTransportFailure(config, effectiveConfig);
      if (retryPrimaryOnFailure &&
          resolver.shouldRetryPrimary(config, effectiveConfig)) {
        final primaryConfig = resolver.primaryConfig(config);
        final result = await _performTrackedRequest(
          config,
          primaryConfig,
          action,
          timeout,
        );
        _pathTracker?.reportSuccess(
          original: config,
          effective: primaryConfig,
          isP2pDirect: false,
        );
        return result;
      }
      rethrow;
    }
  }

  Future<T> _performTrackedRequest<T>(
    AuthConfig original,
    AuthConfig effective,
    Future<T> Function(AuthConfig) action,
    Duration? timeout,
  ) async {
    final watch = Stopwatch()..start();
    try {
      final result = await _withRequestTimeout(
        action(effective),
        timeout: timeout,
      );
      if (result is http.BaseResponse) {
        final path = result.request?.url.path ?? '';
        final sample =
            result.request?.method == 'GET' &&
            [
              '/diagnostics',
              '/models',
              '/providers',
              '/protocol',
              '/filesystem/roots',
              '/sessions',
            ].any(path.endsWith);
        final body =
            result is http.Response &&
                result.statusCode >= 400 &&
                result.body.length <= 64 * 1024
            ? _tryDecodeJsonObject(result.body)
            : null;
        _quality?.recordHttp(
          original,
          statusCode: result.statusCode,
          elapsed: watch.elapsed,
          sampleLatency: sample,
          code: body?['error'],
          requestId:
              result.headers['x-request-id'] ??
              body?['requestId'] ??
              body?['request_id'],
        );
      }
      return result;
    } catch (_) {
      _quality?.recordTransportFailure(original);
      rethrow;
    } finally {
      watch.stop();
    }
  }

  GatewayApiException _responseException(
    http.Response response,
    String fallback,
  ) {
    final json = _tryDecodeJsonObject(response.body);
    final rawSession = json?['session'];
    RemoteSessionModel? session;
    if (rawSession is Map) {
      try {
        session = RemoteSessionModel.fromJson(
          rawSession.cast<String, dynamic>(),
        );
      } catch (_) {
        session = null;
      }
    }

    return GatewayApiException(
      message: _friendlyErrorMessage(response, fallback),
      statusCode: response.statusCode,
      code: json?['error']?.toString(),
      sessionId: json?['sessionId']?.toString(),
      busyReason: json?['busyReason']?.toString(),
      lastTurnId: json?['lastTurnId']?.toString(),
      session: session,
    );
  }

  Future<T> _withRequestTimeout<T>(Future<T> future, {Duration? timeout}) {
    return future.timeout(
      timeout ?? requestTimeout,
      onTimeout: () {
        throw Exception(ProtocolText.current('网关响应超时，请稍后重试；如果持续出现，请重启网关服务。'));
      },
    );
  }

  /// 统一多文件 Multipart 附件上传封装，供 BOT 群与小助手对话附件共用。
  Future<List<SessionAttachmentModel>> _uploadMultipartAttachments(
    AuthConfig config, {
    required String path,
    required List<PendingSessionAttachmentModel> files,
    required String failureMessage,
    required String invalidPayloadMessage,
  }) async {
    if (files.isEmpty) {
      return const [];
    }
    return _withResolvedConfig(
      config,
      (effectiveConfig) async {
        final request = http.MultipartRequest(
          'POST',
          GatewayEndpoint.buildHttpUri(effectiveConfig, path),
        );
        request.headers.addAll(_authHeaders(effectiveConfig));
        for (final file in files) {
          request.files.add(
            await http.MultipartFile.fromPath(
              'files',
              file.path,
              filename: file.name,
            ),
          );
        }
        final streamedResponse = await _gatewayHttpClient.send(request);
        final response = await http.Response.fromStream(streamedResponse);
        if (response.statusCode != 201 && response.statusCode != 200) {
          throw _responseException(response, failureMessage);
        }
        final json = _tryDecodeJsonObject(response.body);
        if (json == null || json['attachments'] is! List) {
          throw GatewayApiException(message: invalidPayloadMessage);
        }
        return (json['attachments'] as List)
            .whereType<Map>()
            .map(
              (item) =>
                  SessionAttachmentModel.fromJson(item.cast<String, dynamic>()),
            )
            .toList(growable: false);
      },
      retryPrimaryOnFailure: false,
      timeout: const Duration(minutes: 2),
    );
  }

  /// 统一带 LAN/Primary 回退的二进制流式下载封装，供会话/群/小助手文件下载共用。
  Future<DownloadedSessionFile> _downloadGatewayBinary(
    AuthConfig config, {
    required String path,
    GatewayFileCache? cache,
    Map<String, String>? queryParameters,
    required String fileName,
    SessionFileDownloadCancellation? cancellation,
    void Function(int received, int? total)? onProgress,
  }) async {
    final previous = await cache?.read();
    final effective = await resolver.resolve(config);
    Future<DownloadedSessionFile> perform(AuthConfig connection) async {
      final result = await environment.fileDownloads.download(
        uri: GatewayEndpoint.buildHttpUri(
          connection,
          path,
          queryParameters: queryParameters,
        ),
        headers: {
          ..._authHeaders(connection),
          if (previous != null) 'If-None-Match': previous.etag,
        },
        fileName: fileName,
        errorMessage: (response) =>
            ProtocolText.current(_friendlyErrorMessage(response, '下载文件失败')),
        cancellation: cancellation,
        onProgress: onProgress,
      );
      try {
        if (result.notModified) {
          await result.file.writeAsBytes(previous!.bytes);
        } else if (result.etag.isNotEmpty) {
          await cache?.store(result.file, result.etag, result.contentType);
        }
        if (cancellation?.isCancelled == true)
          throw SessionFileDownloadCancelled();
        return result;
      } catch (_) {
        await result.dispose();
        rethrow;
      }
    }

    // 下载只限制每段无进展时间；不套普通接口的 12 秒总超时。
    try {
      final artifact = await perform(effective);
      _pathTracker?.reportSuccess(
        original: config,
        effective: effective,
        isP2pDirect: resolver.isP2pDirectConfig(config, effective),
      );
      return artifact;
    } catch (error) {
      if (error is SessionFileDownloadCancelled) rethrow;
      _quality?.recordTransportFailure(config);
      resolver.reportSelectedTransportFailure(config, effective);
      if (!resolver.shouldRetryPrimary(config, effective)) rethrow;
      final primary = resolver.primaryConfig(config);
      final artifact = await perform(primary);
      _pathTracker?.reportSuccess(
        original: config,
        effective: primary,
        isP2pDirect: false,
      );
      return artifact;
    }
  }

  Future<DiagnosticsInfoModel> fetchDiagnostics(AuthConfig config);
}
