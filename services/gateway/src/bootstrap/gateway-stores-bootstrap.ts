import path from "node:path";
import { AgentContentStore } from "../agent-content-store.js";
import { AgentTimelineStore } from "../agent-timeline-store.js";
import { ApprovalStore } from "../approval-store.js";
import { ChunkedAttachmentUploadStore } from "../attachment-chunked-upload.js";
import { BoardDeviceStore } from "../board-device.js";
import { CodexImportSyncCursorStore } from "../codex-import-sync-cursor.js";
import type { GatewayConfig } from "../config.js";
import { InputRequestStore } from "../input-request-store.js";
import { ModelPricingCatalogService } from "../model-pricing-catalog.js";
import { GatewayPersistence } from "../persistence.js";
import { migratePiApprovalRules } from "../pi-agent-approval-policy.js";
import { ScheduleRunOutputStore } from "../schedule-run-output-store.js";
import { MAX_RUN_ENTRIES, ScheduleStore } from "../schedule-store.js";
import {
  ScheduleToolPolicy,
  ScheduleToolTokenRegistry,
} from "../schedule-tool-policy.js";
import { SessionHistoryStore } from "../session-history.js";
import { SessionInsightService } from "../session-insight-service.js";
import { SessionStore } from "../session-store.js";
import { SessionSubagentHistoryStore } from "../session-subagent-history.js";
import { SessionTokenUsageStore } from "../session-token-usage.js";
import { UndoWorkspaceAccess } from "../turn-file-undo-files.js";
import { TurnFileUndoService } from "../turn-file-undo-service.js";
import { TurnFileUndoStore } from "../turn-file-undo-store.js";
import type { LightweightLlmUsageRecord } from "../usage-ledger.js";

export interface GatewayStoresBootstrapDeps {
  config: GatewayConfig;
  dataDirectoryPath: string;
  allowedFilesystemRoots: string[];
  invalidateConsoleDerivedCaches: () => void;
}

/**
 * 装配 Gateway 持久化层与各类核心状态仓库（会话、历史、洞察、审批、定时任务、看板、文件回滚等）。
 */
export function createGatewayStores(deps: GatewayStoresBootstrapDeps) {
  const {
    config,
    dataDirectoryPath,
    allowedFilesystemRoots,
    invalidateConsoleDerivedCaches,
  } = deps;

  const persistence = new GatewayPersistence(dataDirectoryPath, {
    eventHistoryRetention: config.eventHistoryRetention,
  });
  const usageHistorySupplement = persistence.loadUsageHistorySupplement();
  if (usageHistorySupplement) {
    console.info(
      "[gateway] 已加载历史用量补充快照:",
      `${Object.keys(usageHistorySupplement.sessions).length} 个会话，`
        + `${Object.keys(usageHistorySupplement.daily).length} 个活跃日`,
    );
  }
  const sessionTokenUsageSnapshot = persistence.loadSessionTokenUsage();
  const ledger = persistence.openUsageLedger();
  const usageLedgerStore = ledger.store;
  const recoveredUsageSessionCount =
    usageLedgerStore.recoverFromSessionTokenUsage(sessionTokenUsageSnapshot);
  if (recoveredUsageSessionCount > 0) {
    console.warn(
      `[gateway] 已从会话 Token 快照恢复 ${recoveredUsageSessionCount} 个全局账本会话`,
    );
  }
  ledger.schedule();
  const modelPricingCatalog = new ModelPricingCatalogService({
    cacheFilePath: path.join(dataDirectoryPath, "model-pricing-cache.json"),
    userAgent: `rcodex-gateway/${config.gatewayVersion}`,
  });
  modelPricingCatalog.ensureFreshInBackground();
  const sessionTokenUsageStore = new SessionTokenUsageStore(sessionTokenUsageSnapshot,
    (id, token, time) => ledger.tokens().change(id, token, time));
  const codexImportSyncCursorStore = new CodexImportSyncCursorStore(
    persistence.loadCodexImportSyncCursors(),
    (snapshot) => {
      persistence.saveCodexImportSyncCursors(snapshot);
    },
  );
  const sessionStore = new SessionStore(
    persistence.loadSessions(),
    (sessions) => {
      persistence.saveSessions(sessions);
    },
  );
  const clearedClaudeContextCount = sessionTokenUsageStore.clearLegacyClaudeContext(
    sessionStore.listSessions(),
  );
  if (clearedClaudeContextCount > 0) {
    console.info(`[gateway] 已清除 ${clearedClaudeContextCount} 个 Claude 会话的旧上下文估值，累计消耗保留`);
  }
  const clearedAcpContextCount = sessionTokenUsageStore.clearLegacyAcpContext(
    sessionStore.listSessions(),
  );
  if (clearedAcpContextCount > 0) {
    console.info(`[gateway] 已清除 ${clearedAcpContextCount} 个 ACP 会话的旧上下文估值，累计消耗保留`);
  }

  const turnFileUndoRoot = path.join(dataDirectoryPath, "turn-file-undo");
  const turnFileUndo = new TurnFileUndoService({
    store: new TurnFileUndoStore(turnFileUndoRoot),
    access: new UndoWorkspaceAccess(allowedFilesystemRoots, turnFileUndoRoot),
    getSession: (id) => sessionStore.getSessionById(id),
    listSessions: () => sessionStore.listSessions(),
    onError: (code) => console.warn("[turn-file-undo]", code),
  });
  const chunkedAttachmentUploadStore = new ChunkedAttachmentUploadStore();
  const agentContentStore = new AgentContentStore(
    path.join(dataDirectoryPath, "agent-content"),
  );
  const agentTimelineStore = new AgentTimelineStore(
    path.join(dataDirectoryPath, "agent-timeline"),
  );
  const sessionInsightService = new SessionInsightService({
    persistence,
    readDiffContent: (sessionId, ref) => agentContentStore.readAllRetained(sessionId, ref),
    getSession: (sessionId) => sessionStore.getSessionById(sessionId),
    loadRecentEntries: (sessionId, maxEntries) =>
      persistence.loadRecentSessionHistoryEntries(sessionId, maxEntries),
    hasEarlierHistory: (sessionId) =>
      persistence.hasArchivedSessionHistory(sessionId),
  });

  const scheduleRunOutputStore = new ScheduleRunOutputStore(
    path.join(dataDirectoryPath, "schedule-run-results"),
  );
  const restoredScheduleRuns = persistence.loadScheduleRuns().slice(-MAX_RUN_ENTRIES);
  const retainScheduleRunOutputs = (ids: string[]) => {
    try {
      scheduleRunOutputStore.retain(ids);
    } catch {
      console.warn("[schedule-result] 清理过期结果失败，将在后续运行状态更新时重试");
    }
  };
  retainScheduleRunOutputs(restoredScheduleRuns.map((run) => run.id));
  const scheduleStore = new ScheduleStore(
    {
      schedules: persistence.loadSchedules(),
      drafts: persistence.loadScheduleDrafts(),
      runs: restoredScheduleRuns,
      outbox: persistence.loadNotificationOutbox(),
      channels: persistence.loadNotificationChannels(),
    },
    {
      onSchedulesChange: (schedules) => persistence.saveSchedules(schedules),
      onDraftsChange: (drafts) => persistence.saveScheduleDrafts(drafts),
      onRunsChange: (runs) => {
        persistence.saveScheduleRuns(runs);
        retainScheduleRunOutputs(runs.map((run) => run.id));
      },
      onOutboxChange: (entries) => persistence.saveNotificationOutbox(entries),
      onChannelsChange: (channels) => persistence.saveNotificationChannels(channels),
    },
  );
  const scheduleToolTokenRegistry = new ScheduleToolTokenRegistry();
  const scheduleToolPolicy = new ScheduleToolPolicy({
    internalUrl: config.scheduleInternalUrl,
    tokenIssuer: scheduleToolTokenRegistry,
  });

  const restoredApprovals = persistence.loadApprovals();
  const migratedPiRules = migratePiApprovalRules(
    persistence.loadApprovalRules(),
    restoredApprovals,
    sessionStore.listSessions(),
  );
  if (migratedPiRules.changed) {
    persistence.saveApprovalRules(migratedPiRules.rules);
    console.info(`[gateway] 已迁移 ${migratedPiRules.migrated} 条 Pi 长期授权规则`);
  }
  const approvalStore = new ApprovalStore(
    restoredApprovals,
    migratedPiRules.rules,
    (sessionId, approvals) => {
      persistence.saveApprovalsBySession(sessionId, approvals);
      invalidateConsoleDerivedCaches();
    },
    (rules) => {
      persistence.saveApprovalRules(rules);
      invalidateConsoleDerivedCaches();
    },
  );
  const inputRequestStore = new InputRequestStore(
    persistence.loadInputRequests(),
    (sessionId, requests) => {
      persistence.saveInputRequestsBySession(sessionId, requests);
      invalidateConsoleDerivedCaches();
    },
  );
  const boardDeviceStore = new BoardDeviceStore(
    persistence.loadBoardDevices(),
    (devices) => persistence.saveBoardDevices(devices),
  );

  const historyStore = new SessionHistoryStore(
    {
      loadSessionHistorySnapshot: (sessionId, limit, cursor) =>
        persistence.loadSessionHistorySnapshot(sessionId, limit, cursor),
      loadRecentSessionHistoryAsync: (sessionId, rounds) =>
        persistence.loadRecentSessionHistoryAsync(sessionId, rounds),
      streamSessionHistory: (sessionId) => persistence.streamSessionHistory(sessionId),
      loadRecentSessionHistory: (sessionId, maxRounds) =>
        persistence.loadRecentSessionHistory(sessionId, maxRounds),
      loadRecentSessionHistoryEntries: (sessionId, maxEntries) =>
        persistence.loadRecentSessionHistoryEntries(sessionId, maxEntries),
      loadRecentSessionHistoryEntriesBefore: (sessionId, maxEntries, beforeTimestamp) =>
        persistence.loadRecentSessionHistoryEntriesBefore(sessionId, maxEntries, beforeTimestamp),
      loadRecentSessionHistoryEntriesAfter: (sessionId, maxEntries, afterTimestamp) =>
        persistence.loadRecentSessionHistoryEntriesAfter(sessionId, maxEntries, afterTimestamp),
      flushSessionHistory: (sessionId) => persistence.flushSessionHistory(sessionId),
      deleteSessionHistory: (sessionId) => persistence.deleteSessionHistory(sessionId),
    },
    (sessionId, entry) => {
      persistence.appendSessionHistory(sessionId, entry);
      sessionInsightService.record(sessionId, entry);
      if (usageLedgerStore.recordTimelineEntry(entry)) {
        ledger.schedule();
      }
      sessionTokenUsageStore.recordTimelineEntry(entry);
    },
  );
  const subagentHistoryStore = new SessionSubagentHistoryStore({
    loadRecentEntries: (storageKey, maxEntries) =>
      persistence.loadRecentSessionHistoryEntries(storageKey, maxEntries),
    loadRecentEntriesBefore: (storageKey, maxEntries, beforeTimestamp) =>
      persistence.loadRecentSessionHistoryEntriesBefore(storageKey, maxEntries, beforeTimestamp),
    loadRecentEntriesAfter: (storageKey, maxEntries, afterTimestamp) =>
      persistence.loadRecentSessionHistoryEntriesAfter(storageKey, maxEntries, afterTimestamp),
    onAppend: (storageKey, entry) => persistence.appendSessionHistory(storageKey, entry),
    onDelete: (storageKey) => persistence.deleteSessionHistory(storageKey),
  });

  return {
    persistence,
    usageHistorySupplement,
    usageLedgerStore,
    recordLightweightUsage: (record: LightweightLlmUsageRecord) => {
      if (usageLedgerStore.recordLightweightUsage(record)) {
        ledger.schedule();
      }
    },
    modelPricingCatalog,
    sessionTokenUsageStore,
    codexImportSyncCursorStore,
    sessionStore,
    turnFileUndo,
    chunkedAttachmentUploadStore,
    agentContentStore,
    agentTimelineStore,
    sessionInsightService,
    scheduleRunOutputStore,
    scheduleStore,
    scheduleToolTokenRegistry,
    scheduleToolPolicy,
    approvalStore,
    inputRequestStore,
    boardDeviceStore,
    historyStore,
    subagentHistoryStore,
  };
}
