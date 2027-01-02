import 'dart:async';

import 'package:rcodex_protocol/models/remote_session.dart';
import 'package:rcodex_protocol/models/session_attachment.dart';
import 'package:rcodex_protocol/models/session_type.dart';
import 'package:rcodex_protocol/services/gateway_api_exception.dart';

import '../../gateway/desktop_data.dart';
import '../desktop_model_picker.dart';
import 'session_followup_queue_model.dart';

/// 一份草稿复用一个延迟启动请求。首轮响应丢失时先对账，避免重复发送。
class SessionFirstTurn {
  SessionFirstTurn(this.data);

  final DesktopData data;
  final _requestId = generateClientUserMessageId();
  String? _pending;
  bool _sending = false;
  bool _busy = false;
  bool _closed = false;

  Future<RemoteSessionModel> submit({
    required String prompt,
    required List<PendingSessionAttachmentModel> files,
    required SessionType type,
    required String? workspace,
    required DesktopModelPickerValue model,
    required String? permission,
    required void Function(String) progress,
  }) async {
    if (_closed || _busy) throw StateError('草稿不可用');
    _busy = true;
    final api = data.api;
    final endpoint = data.endpoint;
    try {
      progress('正在启动会话…');
      if (_sending && _pending != null) {
        try {
          final session = await api.fetchSession(endpoint, _pending!);
          if (!session.pendingFirstTurn) {
            _pending = null;
            return session;
          }
        } on GatewayApiException catch (error) {
          if (error.statusCode != 404) rethrow;
          _pending = null;
        }
        _sending = false;
      }
      if (_closed) throw StateError('草稿已关闭');
      final deferred = files.isNotEmpty;
      if (!deferred && _pending != null) unawaited(_discardPending());
      final session = await api.createSession(
        endpoint,
        sessionType: type,
        workspacePath: workspace,
        prompt: deferred ? '' : prompt,
        deferFirstTurn: deferred,
        hasAttachments: deferred,
        clientRequestId: deferred ? _requestId : null,
        provider: model.provider,
        providerConfigId: model.providerConfigId,
        model: model.model,
        reasoningEffort: model.reasoningEffort,
        serviceTier: model.serviceTier,
        permissionMode: permission,
      );
      if (!deferred) return session;
      if (session.id.isEmpty || !session.pendingFirstTurn) {
        throw StateError('无可用的待启动会话');
      }
      _pending = session.id;
      if (_closed) throw StateError('草稿已关闭');
      progress('正在上传附件…');
      final attachments = await api.uploadSessionAttachments(
        endpoint,
        sessionId: session.id,
        files: files,
      );
      if (_closed || attachments.length != files.length) {
        throw StateError('附件上传未完成');
      }
      progress('正在发送首条消息…');
      _sending = true;
      final active = await api.continueSession(
        endpoint,
        sessionId: session.id,
        prompt: prompt,
        attachments: attachments,
        serviceTier: model.serviceTier,
      );
      _pending = null;
      return active;
    } finally {
      _busy = false;
      if (_closed) unawaited(_discardPending());
    }
  }

  void dispose() {
    _closed = true;
    if (!_busy) unawaited(_discardPending());
  }

  Future<void> _discardPending() async {
    final id = _pending;
    if (id == null) return;
    _pending = null;
    try {
      final current = await data.api.fetchSession(data.endpoint, id);
      if (current.pendingFirstTurn) {
        await data.api.deleteSession(data.endpoint, sessionId: id);
      }
    } catch (_) {
      // 无法确认仍为草稿时不删除会话。
    }
  }
}
