import 'dart:convert';
import '../models/auth_config.dart';
import '../models/task_board.dart';
import 'gateway_api.dart';
import 'gateway_api_exception.dart';
import 'gateway_endpoint.dart';

extension TaskBoardGatewayApi on GatewayApi {
  Future<TaskBoardSnapshot> getTaskBoard(
    AuthConfig config, {
    String? groupId,
    TaskBoardRange range = TaskBoardRange.today,
    bool includeIgnored = false,
    int limitPerColumn = 20,
  }) async {
    final data = await scheduleRequest(
      config,
      '/botgroups/task-board',
      query: {
        'range': range.value,
        'limitPerColumn': '${limitPerColumn.clamp(1, 100)}',
        if (groupId != null && groupId.isNotEmpty) 'groupId': groupId,
        if (includeIgnored) 'includeIgnored': '1',
      },
    );
    if (data['tasks'] is! List) throw const FormatException('任务看板数据格式异常');
    return TaskBoardSnapshot.fromJson(data);
  }

  Future<TaskBoardBadge> getTaskBoardBadge(AuthConfig config) async =>
      TaskBoardBadge.fromJson(
        await scheduleRequest(config, '/botgroups/task-board/badge'),
      );

  Future<TaskResumeResult> resumeTaskBoardTask(
    AuthConfig config,
    BoardTask task, {
    required String clientRequestId,
  }) async {
    final effective = await resolver.resolve(config).timeout(requestTimeout);
    final response = await environment.httpClient
        .post(
          GatewayEndpoint.buildHttpUri(
            effective,
            '/botgroups/${Uri.encodeComponent(task.groupId)}/task-board/tasks/${Uri.encodeComponent(task.id)}/resume',
          ),
          headers: {
            'Authorization': 'Bearer ${effective.token}',
            'Content-Type': 'application/json',
            'X-Rcodex-Provider-Id': ?providerId,
          },
          body: jsonEncode({
            'clientRequestId': clientRequestId,
            'expectedUpdatedAt': ?task.updatedAt?.toUtc().toIso8601String(),
          }),
        )
        .timeout(requestTimeout);
    final data = jsonDecode(utf8.decode(response.bodyBytes));
    if (data is! Map<String, dynamic>) throw const FormatException('任务响应无效');
    final code = data['error']?.toString();
    final conflict =
        response.statusCode == 409 && code == 'botgroup_task_already_running';
    if (!conflict &&
        (response.statusCode < 200 ||
            response.statusCode >= 300 ||
            data['ok'] != true)) {
      throw GatewayApiException(
        message: '未能继续任务',
        statusCode: response.statusCode,
        code: code,
        busyReason: data['reason']?.toString(),
      );
    }
    final result = TaskResumeResult.fromJson(data, alreadyRunning: conflict);
    final updated = result.task;
    if (updated == null
        ? !conflict
        : updated.id != task.id || updated.groupId != task.groupId) {
      throw const FormatException('任务响应不匹配');
    }
    return result;
  }

  Future<TaskAction> mutateTaskBoardTask(
    AuthConfig config,
    BoardTask task,
    TaskAction action, {
    bool applyToMergeGroup = true,
  }) async {
    final effective = await resolver.resolve(config).timeout(requestTimeout);
    final response = await environment.httpClient
        .patch(
          GatewayEndpoint.buildHttpUri(
            effective,
            '/botgroups/${Uri.encodeComponent(task.groupId)}/task-board/tasks/${Uri.encodeComponent(task.id)}',
          ),
          headers: {
            'Authorization': 'Bearer ${effective.token}',
            'Content-Type': 'application/json',
            'X-Rcodex-Provider-Id': ?providerId,
          },
          body: jsonEncode({
            'action': action.value,
            'applyToMergeGroup': applyToMergeGroup,
          }),
        )
        .timeout(requestTimeout);
    Object? data;
    try {
      data = jsonDecode(utf8.decode(response.bodyBytes));
    } on FormatException {
      throw GatewayApiException(
        message: '任务状态响应异常',
        statusCode: response.statusCode,
      );
    }
    if (response.statusCode < 200 ||
        response.statusCode >= 300 ||
        data is! Map ||
        data['ok'] != true) {
      throw GatewayApiException(
        message: '任务状态更新失败',
        statusCode: response.statusCode,
        code: data is Map ? data['error']?.toString() : null,
      );
    }
    // 以写入时的服务端状态为准，避免撤销覆盖协作者在两次轮询间的修改。
    final overrides = data['previousOverrides'];
    final previous = overrides is Map ? overrides[task.id] : null;
    return switch (previous) {
      {'status': 'done'} => TaskAction.markDone,
      {'status': 'ignored'} => TaskAction.ignore,
      _ => action == TaskAction.ignore ? TaskAction.restore : TaskAction.reopen,
    };
  }

  Future<void> createTaskBoardMerge(
    AuthConfig config, {
    required BoardTask primary,
    required BoardTask secondary,
    String label = '',
    String summary = '',
  }) async {
    if (primary.groupId != secondary.groupId ||
        primary.id == secondary.id ||
        [primary, secondary].any(
          (task) =>
              task.status == BoardStatus.ignored || task.mergeId.isNotEmpty,
        )) {
      throw const GatewayApiException(
        message: '请选择同群内未合并的其他需求',
        code: 'botgroup_task_merge_conflict',
      );
    }
    await scheduleRequest(
      config,
      '/botgroups/${Uri.encodeComponent(primary.groupId)}/task-board/merges',
      method: 'POST',
      body: {
        'primaryTaskId': primary.id,
        'secondaryTaskId': secondary.id,
        if (label.trim().isNotEmpty) 'label': label.trim(),
        if (summary.trim().isNotEmpty) 'summary': summary.trim(),
      },
    );
  }

  Future<void> deleteTaskBoardMerge(
    AuthConfig config,
    BoardMerge merge, {
    String? taskId,
  }) async {
    await scheduleRequest(
      config,
      '/botgroups/${Uri.encodeComponent(merge.groupId)}/task-board/merges/${Uri.encodeComponent(merge.id)}',
      method: 'DELETE',
      query: taskId == null ? null : {'taskId': taskId},
    );
  }
}
