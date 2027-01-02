part of 'gateway_api.dart';

extension BotGroupsGatewayApi on GatewayApi {
  Future<Map<String, dynamic>> _botGroupRequest(
    AuthConfig config,
    String path, {
    String method = 'GET',
    Duration? timeout,
    Map<String, String>? query,
    Map<String, dynamic>? body,
  }) async {
    final http.Response response;
    if (method == 'GET') {
      response = await _getWithEtagCache(
        config,
        path,
        queryParameters: query,
        timeout: timeout,
        persist: path == '/botgroups',
      );
    } else {
      response = await _withResolvedConfig(config, (effective) {
        final uri = GatewayEndpoint.buildHttpUri(
          effective,
          path,
        ).replace(queryParameters: query);
        final headers = _headers(effective);
        return switch (method) {
          'POST' => _gatewayHttpClient.post(
            uri,
            headers: headers,
            body: jsonEncode(body ?? const <String, dynamic>{}),
          ),
          'PATCH' => _gatewayHttpClient.patch(
            uri,
            headers: headers,
            body: jsonEncode(body ?? const <String, dynamic>{}),
          ),
          'PUT' => _gatewayHttpClient.put(
            uri,
            headers: headers,
            body: jsonEncode(body ?? const <String, dynamic>{}),
          ),
          'DELETE' => _gatewayHttpClient.delete(uri, headers: headers),
          _ => _gatewayHttpClient.get(uri, headers: headers),
        };
      }, retryPrimaryOnFailure: false, timeout: timeout);
    }

    if (response.statusCode < 200 || response.statusCode >= 300) {
      final decoded = _tryDecodeJsonObject(response.body);
      final errorCode = decoded?['error']?.toString();
      if (response.statusCode == 404 &&
          (errorCode == 'not_found' || errorCode == null)) {
        throw GatewayApiException(
          message: ProtocolText.current('当前 Gateway 暂不支持协作群功能，请先升级 Gateway。'),
          code: 'botgroup_unsupported',
          statusCode: 404,
        );
      }
      throw _responseException(
        response,
        ProtocolText.current('协作群请求失败，请稍后重试。'),
      );
    }

    final data = _tryDecodeJsonObject(response.body);
    if (data == null) {
      throw GatewayApiException(
        message: ProtocolText.current('网关返回的协作群数据格式异常，请稍后重试。'),
      );
    }
    return data;
  }

  Future<List<GatewayEvent>> fetchBotGroupSessionEvents(
    AuthConfig config,
    String groupId,
    String sessionId, {
    int limit = 60,
  }) async {
    final data = await _botGroupRequest(
      config,
      '/botgroups/${Uri.encodeComponent(groupId)}/sessions/${Uri.encodeComponent(sessionId)}/events',
      query: {'limit': limit.toString()},
    );
    return (data['events'] as List)
        .map(
          (entry) => GatewayEvent.fromJson(
            ((entry as Map)['message'] as Map).cast<String, dynamic>(),
          ),
        )
        .toList(growable: false);
  }

  Future<void> resolveBotGroupApproval(
    AuthConfig config,
    String groupId, {
    required String sessionId,
    required String approvalId,
    required String decision,
  }) async {
    await _botGroupRequest(
      config,
      '/botgroups/${Uri.encodeComponent(groupId)}/sessions/${Uri.encodeComponent(sessionId)}/approvals/${Uri.encodeComponent(approvalId)}/resolve',
      method: 'POST',
      body: {'decision': decision},
    );
  }

  Future<List<BotGroupModel>> fetchBotGroups(AuthConfig config) async {
    final data = await _botGroupRequest(config, '/botgroups');
    final raw = data['groups'];
    if (raw is! List) return const [];
    final groups = raw
        .whereType<Map<String, dynamic>>()
        .map(BotGroupModel.fromJson)
        .toList(growable: false);
    unawaited(
      environment.avatarCache?.saveBotAvatarsFromGroups(config, groups),
    );
    return groups;
  }

  Future<BotGroupModel> createBotGroup(
    AuthConfig config,
    Map<String, dynamic> payload,
  ) async {
    final data = await _botGroupRequest(
      config,
      '/botgroups',
      method: 'POST',
      body: payload,
    );
    final group = BotGroupModel.fromJson(
      (data['group'] as Map<String, dynamic>?) ?? const {},
    );
    unawaited(environment.avatarCache?.saveBotAvatarsFromGroup(config, group));
    return group;
  }

  Future<BotGroupModel> updateBotGroup(
    AuthConfig config,
    String groupId,
    Map<String, dynamic> payload,
  ) async {
    final encoded = Uri.encodeComponent(groupId);
    final data = await _botGroupRequest(
      config,
      '/botgroups/$encoded',
      method: 'PATCH',
      body: payload,
    );
    final group = BotGroupModel.fromJson(
      (data['group'] as Map<String, dynamic>?) ?? const {},
    );
    unawaited(environment.avatarCache?.saveBotAvatarsFromGroup(config, group));
    return group;
  }

  Future<void> deleteBotGroup(AuthConfig config, String groupId) async {
    final encoded = Uri.encodeComponent(groupId);
    await _botGroupRequest(config, '/botgroups/$encoded', method: 'DELETE');
  }

  Future<BotGroupTimelineResponse> fetchBotGroupTimeline(
    AuthConfig config,
    String groupId, {
    int? beforeSeq,
    int? afterSeq,
    int? aroundSeq,
    int limit = 15,
  }) async {
    final encoded = Uri.encodeComponent(groupId);
    final query = <String, String>{'limit': '$limit'};
    if (beforeSeq != null) query['beforeSeq'] = '$beforeSeq';
    if (afterSeq != null) query['afterSeq'] = '$afterSeq';
    if (aroundSeq != null) query['aroundSeq'] = '$aroundSeq';
    final data = await _botGroupRequest(
      config,
      '/botgroups/$encoded/timeline',
      query: query,
    );
    final timeline = BotGroupTimelineResponse.fromJson(data);
    unawaited(
      environment.avatarCache?.saveBotAvatarsFromGroup(config, timeline.group),
    );
    return timeline;
  }

  Future<List<SessionAttachmentModel>> uploadBotGroupAttachments(
    AuthConfig config, {
    required String groupId,
    required List<PendingSessionAttachmentModel> files,
  }) {
    final encodedGroupId = Uri.encodeComponent(groupId);
    return _uploadMultipartAttachments(
      config,
      path: '/botgroups/$encodedGroupId/attachments',
      files: files,
      failureMessage: ProtocolText.current('群附件上传失败'),
      invalidPayloadMessage: ProtocolText.current('网关返回了无法识别的群附件上传结果。'),
    );
  }

  Future<BotGroupSendResult> sendBotGroupMessage(
    AuthConfig config,
    String groupId, {
    required String content,
    String? clientMessageId,
    List<String>? mentions,
    List<SessionAttachmentModel>? attachments,
    bool preferQueue = false,
    bool forceInterrupt = false,
    int? replyToAskSeq,
    BotGroupSelection? selection,
    String? replyToAskId,
    int? replyToSeq,
    MessageQuoteRef? quote,
  }) async {
    final encoded = Uri.encodeComponent(groupId);
    final trimmedReplyToId = replyToAskId?.trim();
    final data = await _botGroupRequest(
      config,
      '/botgroups/$encoded/messages',
      method: 'POST',
      // 路由可等待 15 秒，直连与加密中继共用独立的发送预算。
      timeout: const Duration(seconds: 30),
      body: {
        if (clientMessageId != null) 'clientMessageId': clientMessageId,
        if (selection != null)
          ...selection.body(trimmedReplyToId, replyToAskSeq)
        else ...{
            'content': content,
            if (mentions != null && mentions.isNotEmpty) 'mentions': mentions,
            if (attachments != null && attachments.length > 0)
              'attachments': attachments
                  .map((e) => e.toJson())
                  .toList(growable: false),
            if (forceInterrupt) 'interrupt': true,
            if (preferQueue) 'deliveryMode': 'queue',
            if (replyToAskSeq != null && replyToAskSeq > 0)
              'replyToAskSeq': replyToAskSeq,
            if (trimmedReplyToId != null && trimmedReplyToId.isNotEmpty)
              'replyToAskId': trimmedReplyToId,
            if (replyToSeq != null && replyToSeq > 0) 'replyToSeq': replyToSeq,
            if (quote != null) 'quote': quote.toJson(),
          },
      },
    );
    return BotGroupSendResult.fromJson(data);
  }

  Future<BotGroupDismissAskResult> dismissBotGroupAsk(
    AuthConfig config,
    String groupId,
    String askRef, {
    String reason = 'user_dismissed',
  }) async {
    final encodedGroup = Uri.encodeComponent(groupId);
    final encodedRef = Uri.encodeComponent(askRef);
    final data = await _botGroupRequest(
      config,
      '/botgroups/$encodedGroup/asks/$encodedRef/dismiss',
      method: 'POST',
      body: {'reason': reason},
    );
    return BotGroupDismissAskResult.fromJson(data);
  }

  Future<InputRequestModel> resolveBotGroupInput(
    AuthConfig config,
    String groupId,
    String requestId, {
    required Map<String, List<String>> answers,
    String? submissionId,
    List<String> skippedQuestionIds = const [],
    bool continueAfterTurn = false,
    bool cancel = false,
  }) async {
    final encodedGroup = Uri.encodeComponent(groupId);
    final encodedRequest = Uri.encodeComponent(requestId);
    final data = await _botGroupRequest(
      config,
      '/botgroups/$encodedGroup/inputs/$encodedRequest/resolve',
      method: 'POST',
      body: {
        'answers': answers,
        'submissionId': ?submissionId,
        'skippedQuestionIds': skippedQuestionIds,
        'continueAfterTurn': continueAfterTurn,
        if (cancel) 'cancel': true,
      },
    );
    return InputRequestModel.fromJson(
      (data['request'] as Map?)?.cast<String, dynamic>() ?? const {},
    );
  }

  Future<BotGroupDirectoryListingModel> fetchBotGroupFiles(
    AuthConfig config,
    String groupId, {
    BotGroupFileScope scope = BotGroupFileScope.deliverables,
    String path = '',
  }) async {
    final encoded = Uri.encodeComponent(groupId);
    final data = await _botGroupRequest(
      config,
      '/botgroups/$encoded/files',
      query: {
        'scope': scope.wireValue,
        if (path.trim().isNotEmpty) 'path': path.trim(),
      },
    );
    if (data['listing'] is! Map) {
      throw GatewayApiException(
        message: ProtocolText.current('网关返回的群文件目录格式异常。'),
      );
    }
    return BotGroupDirectoryListingModel.fromJson(
      (data['listing'] as Map).cast<String, dynamic>(),
    );
  }

  Future<DownloadedSessionFile> downloadBotGroupAttachment(
    AuthConfig config, {
    required String groupId,
    required String attachmentId,
    required String fileName,
    SessionFileDownloadCancellation? cancellation,
    void Function(int received, int? total)? onProgress,
  }) {
    final encodedGroupId = Uri.encodeComponent(groupId);
    final encodedAttachmentId = Uri.encodeComponent(attachmentId);
    return _downloadGatewayBinary(
      config,
      path: '/botgroups/$encodedGroupId/attachments/$encodedAttachmentId',
      fileName: fileName,
      cancellation: cancellation,
      onProgress: onProgress,
    );
  }

  Future<void> interruptBotGroup(
    AuthConfig config,
    String groupId, {
    String? botId,
    bool? resetSession,
  }) async {
    final encoded = Uri.encodeComponent(groupId);
    await _botGroupRequest(
      config,
      '/botgroups/$encoded/interrupt',
      method: 'POST',
      body: {
        if (botId != null && botId.trim().isNotEmpty) 'botId': botId.trim(),
        'resetSession': ?resetSession,
      },
    );
  }

  Future<void> resetBotGroupContext(AuthConfig config, String groupId) async {
    final encoded = Uri.encodeComponent(groupId);
    await _botGroupRequest(
      config,
      '/botgroups/$encoded/reset-context',
      method: 'POST',
      body: const {},
    );
  }

  Future<BotGroupGlobalSettingsModel> fetchBotGroupSettings(
    AuthConfig config,
  ) async {
    final data = await _botGroupRequest(config, '/botgroups/settings');
    return BotGroupGlobalSettingsModel.fromJson(
      data['settings'] as Map<String, dynamic>?,
    );
  }

  Future<BotGroupGlobalSettingsModel> updateBotGroupSettings(
    AuthConfig config, {
    String? autoRouteProviderConfigId,
    String? autoRouteModel,
  }) async {
    final trimmedProvider = autoRouteProviderConfigId?.trim() ?? '';
    final trimmedModel = autoRouteModel?.trim() ?? '';
    final data = await _botGroupRequest(
      config,
      '/botgroups/settings',
      method: 'PUT',
      body: {
        'autoRouteProviderConfigId': trimmedProvider.isEmpty
            ? null
            : trimmedProvider,
        'autoRouteModel': trimmedProvider.isEmpty || trimmedModel.isEmpty
            ? null
            : trimmedModel,
      },
    );
    return BotGroupGlobalSettingsModel.fromJson(
      data['settings'] as Map<String, dynamic>?,
    );
  }

  /// 生成协作群 AI 编排方案草稿（对齐 `POST /botgroups/ai-draft`，支持用户主动取消）。
  Future<BotGroupAiDraftResult> generateBotGroupAiDraft(
    AuthConfig config, {
    required String prompt,
    String? workspacePath,
    bool preferReuseExisting = true,
    int? maxNewBots,
    String? provider,
    String? providerConfigId,
    String? model,
    String? reasoningEffort,
    BotGroupAiDraftCancellation? cancellation,
  }) async {
    if (cancellation?.isCancelled == true) {
      throw const BotGroupAiDraftCancelledException();
    }
    final cancelCompleter = Completer<http.Response>();
    void onCancelled() {
      if (!cancelCompleter.isCompleted) {
        cancelCompleter.completeError(
          const BotGroupAiDraftCancelledException(),
        );
      }
    }

    final normalizedEffort = reasoningEffort?.trim().toLowerCase() ?? '';
    final timeout =
        const {'high', 'xhigh', 'ultra', 'max'}.contains(normalizedEffort)
        ? const Duration(seconds: 195)
        : const Duration(seconds: 135);

    cancellation?.addListener(onCancelled);
    try {
      final requestFuture = _withResolvedConfig(
        config,
        (effective) => _gatewayHttpClient.post(
          GatewayEndpoint.buildHttpUri(effective, '/botgroups/ai-draft'),
          headers: _headers(effective),
          body: jsonEncode({
            'prompt': prompt.trim(),
            if (workspacePath != null && workspacePath.trim().isNotEmpty)
              'workspacePath': workspacePath.trim(),
            'preferReuseExisting': preferReuseExisting,
            'maxNewBots': ?maxNewBots,
            if (provider != null && provider.trim().isNotEmpty)
              'provider': provider.trim(),
            if (providerConfigId != null && providerConfigId.trim().isNotEmpty)
              'providerConfigId': providerConfigId.trim(),
            if (model != null && model.trim().isNotEmpty) 'model': model.trim(),
            if (reasoningEffort != null && reasoningEffort.trim().isNotEmpty)
              'reasoningEffort': reasoningEffort.trim(),
          }),
        ),
        retryPrimaryOnFailure: false,
        timeout: timeout,
      );
      final response = await Future.any<http.Response>([
        requestFuture,
        cancelCompleter.future,
      ]);
      if (cancellation?.isCancelled == true) {
        throw const BotGroupAiDraftCancelledException();
      }
      if (response.statusCode < 200 || response.statusCode >= 300) {
        throw _responseException(
          response,
          ProtocolText.current('AI 生成协作群方案失败'),
        );
      }
      final data = _tryDecodeJsonObject(response.body);
      if (data == null || data['draft'] is! Map) {
        throw GatewayApiException(
          message: ProtocolText.current('网关返回的协作群 AI 方案格式异常，请稍后重试。'),
        );
      }
      return BotGroupAiDraftResult.fromJson(data);
    } finally {
      cancellation?.removeListener(onCancelled);
    }
  }

  BotGroupAiCommitException? _tryParseAiCommitException(
    http.Response response,
    String fallbackMessage,
  ) {
    final decoded = _tryDecodeJsonObject(response.body);
    if (decoded == null || !decoded.containsKey('rolledBack')) {
      return null;
    }
    final rawPartial = decoded['partialCreatedBotIds'];
    final rawWarnings = decoded['rollbackWarnings'];
    final base = _responseException(response, fallbackMessage);
    return BotGroupAiCommitException(
      message: base.message,
      statusCode: response.statusCode,
      code: base.code,
      rolledBack: decoded['rolledBack'] is bool
          ? decoded['rolledBack'] as bool
          : null,
      partialCreatedBotIds: rawPartial is List
          ? rawPartial
                .map((e) => e.toString().trim())
                .where((e) => e.isNotEmpty)
                .toList(growable: false)
          : const [],
      rollbackWarnings: rawWarnings is List
          ? rawWarnings
                .map((e) => e.toString().trim())
                .where((e) => e.isNotEmpty)
                .toList(growable: false)
          : const [],
    );
  }

  /// 提交确认后的 AI 协作群编排（对齐 `POST /botgroups/ai-commit`，支持幂等键与回滚报错）。
  Future<BotGroupCreateResult> commitBotGroupAi(
    AuthConfig config,
    BotGroupAiCommitPayload payload,
  ) async {
    final response = await _withResolvedConfig(
      config,
      (effective) => _gatewayHttpClient.post(
        GatewayEndpoint.buildHttpUri(effective, '/botgroups/ai-commit'),
        headers: _headers(effective),
        body: jsonEncode(payload.toJson()),
      ),
      retryPrimaryOnFailure: false,
      timeout: const Duration(seconds: 60),
    );
    if (response.statusCode < 200 || response.statusCode >= 300) {
      final commitErr = _tryParseAiCommitException(
        response,
        ProtocolText.current('创建协作群失败，请稍后重试。'),
      );
      if (commitErr != null) throw commitErr;
      throw _responseException(
        response,
        ProtocolText.current('创建协作群失败，请稍后重试。'),
      );
    }
    final data = _tryDecodeJsonObject(response.body);
    if (data == null || data['group'] is! Map) {
      throw GatewayApiException(
        message: ProtocolText.current('网关返回的协作群数据格式异常，请稍后重试。'),
      );
    }
    final result = BotGroupCreateResult.fromJson(data);
    unawaited(
      environment.avatarCache?.saveBotAvatarsFromGroup(config, result.group),
    );
    if (result.createdBots.isNotEmpty) {
      unawaited(
        environment.avatarCache?.saveBotAvatarsFromBots(
          config,
          result.createdBots,
        ),
      );
    }
    return result;
  }

  /// 拉取组织团队蓝图列表（对齐 `GET /templates/blueprints`）。
  Future<List<OrgBlueprintSummaryModel>> listOrgBlueprints(
    AuthConfig config, {
    String? source,
    String? category,
    String? query,
  }) async {
    final params = <String, String>{
      if (source != null && source.trim().isNotEmpty && source != 'all')
        'source': source.trim(),
      if (category != null && category.trim().isNotEmpty && category != 'all')
        'category': category.trim(),
      if (query != null && query.trim().isNotEmpty) 'q': query.trim(),
    };
    final response = await _getWithEtagCache(
      config,
      '/templates/blueprints',
      queryParameters: params.isEmpty ? null : params,
    );
    if (response.statusCode < 200 || response.statusCode >= 300) {
      throw _responseException(response, ProtocolText.current('加载团队模板列表失败'));
    }
    final data = _tryDecodeJsonObject(response.body);
    if (data == null) {
      throw GatewayApiException(
        message: ProtocolText.current('网关返回的团队模板数据格式异常，请稍后重试。'),
      );
    }
    final rawBlueprints = data['blueprints'];
    if (rawBlueprints is! List) return const [];
    return rawBlueprints
        .whereType<Map>()
        .map(
          (item) =>
              OrgBlueprintSummaryModel.fromJson(item.cast<String, dynamic>()),
        )
        .where((item) => item.id.isNotEmpty)
        .toList(growable: false);
  }

  /// 获取组织蓝图详情与后端预匹配的 `reusableBots`（对齐 `GET /templates/blueprints/:id`）。
  Future<OrgBlueprintDetailResponse> getOrgBlueprintDetail(
    AuthConfig config,
    String id,
  ) async {
    final encoded = Uri.encodeComponent(id.trim());
    final response = await _getWithEtagCache(
      config,
      '/templates/blueprints/$encoded',
    );
    if (response.statusCode < 200 || response.statusCode >= 300) {
      throw _responseException(response, ProtocolText.current('加载团队模板详情失败'));
    }
    final data = _tryDecodeJsonObject(response.body);
    if (data == null || data['blueprint'] is! Map) {
      throw GatewayApiException(
        message: ProtocolText.current('网关返回的团队模板详情格式异常，请稍后重试。'),
      );
    }
    return OrgBlueprintDetailResponse.fromJson(data);
  }

  /// 应用组织蓝图原子创建协作群（对齐 `POST /templates/blueprints/:id/apply`）。
  Future<BotGroupCreateResult> applyOrgBlueprint(
    AuthConfig config,
    String blueprintId,
    ApplyOrgBlueprintPayload payload,
  ) async {
    final encoded = Uri.encodeComponent(blueprintId.trim());
    final response = await _withResolvedConfig(
      config,
      (effective) => _gatewayHttpClient.post(
        GatewayEndpoint.buildHttpUri(
          effective,
          '/templates/blueprints/$encoded/apply',
        ),
        headers: _headers(effective),
        body: jsonEncode(payload.toJson()),
      ),
      retryPrimaryOnFailure: false,
      timeout: const Duration(seconds: 60),
    );
    if (response.statusCode < 200 || response.statusCode >= 300) {
      final commitErr = _tryParseAiCommitException(
        response,
        ProtocolText.current('使用模板创建协作群失败，请稍后重试。'),
      );
      if (commitErr != null) throw commitErr;
      throw _responseException(
        response,
        ProtocolText.current('使用模板创建协作群失败，请稍后重试。'),
      );
    }
    final data = _tryDecodeJsonObject(response.body);
    if (data == null || data['group'] is! Map) {
      throw GatewayApiException(
        message: ProtocolText.current('网关返回的协作群数据格式异常，请稍后重试。'),
      );
    }
    final result = BotGroupCreateResult.fromJson(data);
    unawaited(
      environment.avatarCache?.saveBotAvatarsFromGroup(config, result.group),
    );
    if (result.createdBots.isNotEmpty) {
      unawaited(
        environment.avatarCache?.saveBotAvatarsFromBots(
          config,
          result.createdBots,
        ),
      );
    }
    return result;
  }

  /// 跨群一键转单（对齐 `POST /botgroups/:sourceGroupId/transfer`）。
  Future<BotGroupTransferResult> transferBotGroupMessage(
    AuthConfig config,
    String sourceGroupId, {
    required String targetGroupId,
    int? sourceSeq,
    required String content,
    List<String>? mentions,
    bool autoCallback = false,
    bool includeArtifacts = true,
    String? clientTransferId,
  }) async {
    final encoded = Uri.encodeComponent(sourceGroupId.trim());
    final data = await _botGroupRequest(
      config,
      '/botgroups/$encoded/transfer',
      method: 'POST',
      body: {
        'targetGroupId': targetGroupId.trim(),
        if (sourceSeq != null && sourceSeq > 0) 'sourceSeq': sourceSeq,
        'content': content,
        if (mentions != null && mentions.isNotEmpty) 'mentions': mentions,
        'autoCallback': autoCallback,
        'includeArtifacts': includeArtifacts,
        if (clientTransferId != null && clientTransferId.trim().isNotEmpty)
          'clientTransferId': clientTransferId.trim(),
      },
    );
    return BotGroupTransferResult.fromJson(data);
  }

  /// 跨群待拍板集中入口（对齐 `GET /botgroups/pending-asks`）。
  Future<BotGroupCrossGroupPendingAsksResponse> fetchPendingBotGroupAsks(
    AuthConfig config, {
    String sort = 'oldest',
  }) async {
    final data = await _botGroupRequest(
      config,
      '/botgroups/pending-asks',
      query: {'sort': sort == 'newest' ? 'newest' : 'oldest'},
    );
    return BotGroupCrossGroupPendingAsksResponse.fromJson(data);
  }

  /// 协作群右侧需求导轨分页查询（对齐 `GET /botgroups/:groupId/demand-anchors`）。
  Future<BotGroupDemandAnchorsPageModel> fetchBotGroupDemandAnchors(
    AuthConfig config,
    String groupId, {
    int? beforeSeq,
    int limit = 50,
    bool includeDecisions = false,
  }) async {
    final encoded = Uri.encodeComponent(groupId.trim());
    final data = await _botGroupRequest(
      config,
      '/botgroups/$encoded/demand-anchors',
      query: {
        if (beforeSeq != null && beforeSeq > 0) 'beforeSeq': '$beforeSeq',
        'limit': '${limit.clamp(1, 100)}',
        if (includeDecisions) 'includeDecisions': 'true',
      },
    );
    return BotGroupDemandAnchorsPageModel.fromJson(data);
  }

  /// 协作群成员会话审计摘要列表（对齐 `GET /botgroups/:groupId/sessions`）。
  Future<List<BotGroupSessionItemModel>> fetchBotGroupSessions(
    AuthConfig config,
    String groupId,
  ) async {
    final encoded = Uri.encodeComponent(groupId.trim());
    final data = await _botGroupRequest(
      config,
      '/botgroups/$encoded/sessions',
    );
    final raw = data['sessions'] ?? data['items'];
    if (raw is! List) return const [];
    return raw
        .whereType<Map>()
        .map(
          (e) => BotGroupSessionItemModel.fromJson(e.cast<String, dynamic>()),
        )
        .where((s) => s.sessionId.isNotEmpty)
        .toList(growable: false);
  }
}
