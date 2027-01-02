import 'dart:convert';
import '../models/chat_image.dart';
import '../models/auth_config.dart';
import 'attachment_file_cache_service.dart';
import '../di/service_registry.dart';
import 'package:http/http.dart' as http;
import 'package:rcodex_protocol/contracts/gateway_api_environment.dart';
import 'package:rcodex_protocol/services/gateway_api.dart' as protocol;

import 'gateway_connection_path_tracker.dart';
import 'gateway_connection_quality.dart';
import 'gateway_connection_resolver.dart';
import 'gateway_http_etag_cache.dart';
import 'relay_e2ee_http_client.dart';
import 'session_file_download_service.dart';

export 'package:rcodex_protocol/services/gateway_api.dart' hide GatewayApi;

class GatewayApi extends protocol.GatewayApi {
  @override
  protocol.GatewayFileCache? fileCache(
    AuthConfig config,
    String? namespaceId,
    bool group,
    String target,
    String? scope,
    String path,
  ) {
    if (target.trim().isEmpty || path.trim().isEmpty) return null;
    return DiskGatewayFile(
      ServiceRegistry.attachmentFileCache,
      AttachmentFileCacheKey(
        namespaceId: ChatImageSourceModel.resolveGatewayIsolationKey(
          config,
          namespaceId: namespaceId,
        ),
        scope: scope == null
            ? (group
                  ? AttachmentCacheScope.botgroup
                  : AttachmentCacheScope.taskbot)
            : (group
                  ? AttachmentCacheScope.botgroupFile
                  : AttachmentCacheScope.taskbotFile),
        targetId: AttachmentFileCacheKey.isolatedTarget(config, target),
        attachmentId: scope == null
            ? path
            : jsonEncode([providerId, scope, path]),
      ),
    );
  }

  static const sessionAttachmentChunkBytes =
      protocol.GatewayApi.sessionAttachmentChunkBytes;

  const GatewayApi({
    super.providerId,
    super.environment = const MobileGatewayApiEnvironment(),
    GatewayConnectionResolver resolver = const GatewayConnectionResolver(),
    GatewayConnectionPathTracker? connectionPathTracker,
    GatewayConnectionQuality? connectionQuality,
    super.requestTimeout,
    super.sessionStartupTimeout,
    super.sessionImportPollInterval,
  }) : super(
         resolver: resolver,
         connectionPathTracker: connectionPathTracker,
         connectionQuality: connectionQuality,
       );

  @override
  GatewayConnectionResolver get resolver =>
      super.resolver as GatewayConnectionResolver;

  @override
  GatewayConnectionPathTracker? get connectionPathTracker =>
      super.connectionPathTracker as GatewayConnectionPathTracker?;

  @override
  GatewayConnectionQuality? get connectionQuality =>
      super.connectionQuality as GatewayConnectionQuality?;

  @override
  GatewayApi forProvider(String? id) => id == null || id.isEmpty
      ? this
      : GatewayApi(
          providerId: id,
          environment: environment,
          resolver: resolver,
          connectionPathTracker: connectionPathTracker,
          connectionQuality: connectionQuality,
          requestTimeout: requestTimeout,
          sessionStartupTimeout: sessionStartupTimeout,
          sessionImportPollInterval: sessionImportPollInterval,
        );
}

final class MobileGatewayApiEnvironment extends GatewayApiEnvironment {
  const MobileGatewayApiEnvironment({
    this._etagCache,
    this._pathSink,
    this._qualitySink,
    this._avatarCache,
  });
  final GatewayHttpEtagCache? _etagCache;
  final GatewayConnectionPathTracker? _pathSink;
  final GatewayConnectionQuality? _qualitySink;
  final GatewayAvatarCache? _avatarCache;

  @override
  bool get partialQuota => true;

  @override
  http.Client wrapUploadClient(http.Client inner) =>
      createRelayE2eeClient(inner);

  @override
  http.Client get httpClient => sharedRelayE2eeHttpClient;

  @override
  GatewayHttpEtagCache get etagCache =>
      _etagCache ?? ServiceRegistry.gatewayHttpEtagCache;

  @override
  SessionFileDownloadService get fileDownloads =>
      const SessionFileDownloadService();

  @override
  GatewayConnectionPathTracker get pathSink =>
      _pathSink ?? ServiceRegistry.connectionPathTracker;

  @override
  GatewayConnectionQuality get qualitySink =>
      _qualitySink ?? ServiceRegistry.connectionQuality;

  @override
  GatewayAvatarCache get avatarCache =>
      _avatarCache ?? ServiceRegistry.botAvatarCache;
}
