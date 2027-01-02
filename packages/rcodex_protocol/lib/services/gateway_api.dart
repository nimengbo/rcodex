import 'dart:async';
import 'dart:convert';
import 'dart:io';
import 'dart:math';
import 'dart:typed_data';

import 'package:crypto/crypto.dart' show sha256;
import 'package:http/http.dart' as http;

import '../models/network_proxy_settings.dart';
import '../models/office_voice_models.dart';
import '../l10n/protocol_text.dart';
import '../models/account_profile.dart';
import '../models/approval_request.dart';
import '../models/turn_file_undo.dart';
import '../models/approval_rule.dart';
import '../models/agent_preset_catalog.dart';
import '../models/agent_provider_config.dart';
import '../models/agent_timeline_item.dart';
import '../models/assistant_content_block.dart';
import '../models/auth_config.dart';
import '../models/automation.dart';
import '../models/board_pairing.dart';
import '../models/botgroup_demand_anchor.dart';
import '../models/botgroup_session_item.dart';
import '../models/claude_code_config.dart';
import '../models/codex_account_usage.dart';
import '../models/codex_provider_config.dart';
import '../models/codex_memory_settings.dart';
import '../models/codex_extension.dart';
import '../models/directory_entry.dart';
import '../models/diagnostics_info.dart';
import '../models/extension_center.dart';
import '../models/gateway_event.dart';
import '../models/gateway_update_status.dart';
import '../models/gateway_protocol_capabilities.dart';
import '../models/session_followup_queue.dart';
import '../models/message_quote_ref.dart';
import '../models/memory_center.dart';
import '../models/memory_hygiene.dart';
import '../models/needs_input.dart';
import '../models/input_request.dart';
import '../models/importable_thread.dart';
import '../models/provider_quota_summary.dart';
import '../models/provider_usage.dart';
import '../models/provider_voucher.dart';
import '../models/pi_model_metadata.dart';
import '../models/remote_document.dart';
import '../models/remote_node.dart';
import '../models/remote_session.dart';
import '../models/runtime_model_catalog.dart';
import '../models/computer_use_sandbox.dart';
import '../models/runtime_settings.dart';
import '../models/settings_pack_backup.dart';
import '../models/system_storage.dart';
import '../models/ui_style_pack.dart';
import '../models/schedule_draft.dart';
import '../models/schedule_configuration.dart';
import '../models/session_attachment.dart';
import '../models/session_change.dart';
import '../models/session_file_link.dart';
import '../models/session_import_job.dart';
import '../models/session_page.dart';
import '../models/session_subagent_event_page.dart';
import '../models/session_subagent_snapshot.dart';
import '../models/session_summary.dart';
import '../models/session_type.dart';
import '../models/session_token_usage.dart';
import '../models/skill_center.dart';
import '../models/botgroup.dart';
import '../models/botgroup_creation.dart';
import '../models/taskbot.dart';
import '../models/taskbot_creation.dart' hide RoleTemplateSummaryModel;
import '../models/taskbot_creation.dart'
    as taskbot_creation
    show RoleTemplateSummaryModel;
import '../models/taskbot_worklog.dart';
import '../models/template_library.dart'
    hide OrgBlueprintDetailResponse, OrgBlueprintSummaryModel;
import '../models/template_library.dart'
    as templates
    show OrgBlueprintDetailResponse;
import '../models/token_usage_dashboard.dart';
import '../models/leaderboard_board.dart';
import '../models/leaderboard_honors.dart';
import '../models/leaderboard_settings.dart';
import '../models/user_plugin.dart';
import '../models/workspace_directory_page.dart';
import '../models/workspace_file_reference.dart';
import '../models/workspace_roots.dart';
import '../models/workspace_git_status.dart';
import '../models/workspace_git_history.dart';
import '../contracts/gateway_api_environment.dart';
import '../contracts/gateway_transport.dart';
import 'gateway_avatar_media_path.dart';
import 'gateway_api_exception.dart';
import '../models/botgroup_todo.dart';
import 'relay_e2ee_crypto.dart' show parseRelayE2eeTarget;
import 'gateway_endpoint.dart';
import 'gateway_http_etag_cache.dart';
import 'session_file_download_service.dart';
export '../models/network_proxy_settings.dart';
export '../models/office_voice_models.dart';

part 'gateway_api_schedule_configuration.dart';
part 'gateway_api_schedules.dart';
part 'gateway_api_subagent_stop.dart';
part 'gateway_api_botgroups.dart';
part 'gateway_api_needs_input.dart';
part 'gateway_api_todos.dart';
part 'gateway_api_directories.dart';
part 'gateway_api_file_upload.dart';
part 'gateway_api_memory.dart';
part 'gateway_api_account.dart';
part 'gateway_api_runtimes.dart';
part 'gateway_api_taskbots.dart';
part 'gateway_api_taskbot_request.dart';
part 'gateway_api_taskbot_groups.dart';
part 'gateway_api_dispatch.dart';
part 'gateway_api_usage_report.dart';
part 'gateway_api_leaderboard.dart';
part 'gateway_api_base.dart';
part 'gateway_api_sessions.dart';
part 'gateway_api_session_events.dart';
part 'gateway_api_session_controls.dart';
part 'gateway_api_session_import.dart';
part 'gateway_api_session_attachments.dart';
part 'gateway_api_providers.dart';
part 'gateway_api_provider_accounts.dart';
part 'gateway_api_runtime_configuration.dart';
part 'gateway_api_extensions.dart';
part 'gateway_api_proxy.dart';
part 'gateway_api_ui_style_packs.dart';
part 'gateway_api_computer_use_sandbox.dart';
part 'gateway_api_system_storage.dart';
part 'gateway_api_settings_backup.dart';
part 'gateway_api_system.dart';
part 'gateway_api_workspace_files.dart';
part 'gateway_api_inline_images.dart';
part 'gateway_api_voice.dart';
part 'gateway_api_templates.dart';
part 'gateway_api_skill_center.dart';
part 'gateway_api_user_plugins.dart';
part 'gateway_api_voucher.dart';
part 'gateway_api_remote_nodes.dart';

class SessionEventPage {
  const SessionEventPage({
    required this.events,
    required this.hasMore,
    required this.nextBefore,
    this.nextAfter,
    this.tokenUsage,
    this.turnFileCounts = const {},
    this.turnFileChanges = const {},
  });

  final List<GatewayEvent> events;
  final bool hasMore;
  final String? nextBefore;
  final String? nextAfter;
  final SessionTokenUsageModel? tokenUsage;
  final Map<String, int> turnFileCounts;
  final Map<String, SessionTurnFileChangesModel> turnFileChanges;
}

class GatewayApi extends _GatewayApiBase
    with
        _GatewayApiSessions,
        _GatewayApiSessionEvents,
        _GatewayApiSessionControls,
        _GatewayApiSessionImport,
        _GatewayApiSessionAttachments,
        _GatewayApiProviders,
        _GatewayApiProviderAccounts,
        _GatewayApiRuntimeConfiguration,
        _GatewayApiExtensions,
        _GatewayApiSystem,
        _GatewayApiProxy,
        _GatewayApiWorkspaceFiles,
        _GatewayApiTemplates,
        _GatewayApiSkillCenter,
        _GatewayApiUserPlugins,
        _GatewayApiVoucher,
        _GatewayApiRemoteNodes {
  static const int sessionAttachmentChunkBytes = 2 * 1024 * 1024;

  const GatewayApi({
    super.providerId,
    super.resolver,
    super.connectionPathTracker,
    super.connectionQuality,
    super.environment,
    super.requestTimeout,
    super.sessionStartupTimeout,
    super.sessionImportPollInterval,
  });

  // 绑定独立的 Provider，避免切换扩展来源时修改共享连接状态。
  GatewayApi forProvider(String? id) => id == null || id.isEmpty
      ? this
      : GatewayApi(
          providerId: id,
          resolver: resolver,
          connectionPathTracker: connectionPathTracker,
          connectionQuality: connectionQuality,
          environment: environment,
          requestTimeout: requestTimeout,
          sessionStartupTimeout: sessionStartupTimeout,
          sessionImportPollInterval: sessionImportPollInterval,
        );
}

int? _nonNegativeInt(Object? value) {
  final parsed = value is int
      ? value
      : value is num
      ? value.round()
      : int.tryParse(value?.toString() ?? '');
  return parsed != null && parsed >= 0 ? parsed : null;
}

class _ChunkedAttachmentUnsupportedException implements Exception {
  const _ChunkedAttachmentUnsupportedException();
}
