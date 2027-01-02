import { randomBytes } from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import { PersistenceBatch, keepRecent } from "./persistence-batch.js";
import type { ApprovalRequest, ApprovalRule } from "./approval.js";
import type { BoardDevice } from "./board-device.js";
import type { StoredClaudeCodeConfig } from "./claude-code-config.js";
import type { CodexImportSyncCursorSnapshot } from "./codex-import-sync-cursor.js";
import type { StoredCodexProviderConfig } from "./codex-provider-config.js";
import type { StoredProviderConfig } from "./provider-config.js";
import type { InputRequest } from "./input-request.js";
import type {
  NotificationChannel,
  NotificationOutboxEntry,
} from "./notification.js";
import type { ServerMessage } from "./protocol.js";
import type {
  ScheduleDefinition,
  ScheduleDraft,
  ScheduleRun,
} from "./schedule.js";
import { SegmentedEventHistoryStore } from "./segmented-event-history.js";
import { readHistoryBackward, type HistoryReadCursor } from "./session-history-backward-reader.js";
import { SessionHistoryMigrator } from "./session-history-migrator.js";
import {
  parseAfterCursor,
  trimSessionTimelineEntriesToRecentTimestampBoundary,
  trimSessionTimelineEntriesToRecentRounds,
  type SessionTimelineEntry,
} from "./session-history.js";
import type { SessionTokenUsageStoreSnapshot } from "./session-token-usage.js";
import type { RemoteSession } from "./session.js";
import type {
  EventHistoryRetentionExecutionResult,
  EventHistoryRetentionPolicy,
} from "./event-history-retention.js";
import { UsageLedgerSqlite } from "./usage-ledger-sqlite.js";
import { CoalescedJsonWriter } from "./coalesced-json-writer.js";
import { DeferredSqliteWrite } from "./sqlite-json-migration.js";
import { SessionsSqlite } from "./sessions-sqlite.js";
import { SchedulesSqlite } from "./schedules-sqlite.js";
import {
  normalizeInstalledChannelPluginStates,
  type InstalledChannelPluginState,
} from "./channel-plugin-state.js";
import {
  normalizeFeishuConversationMappings,
  type FeishuConversationMapping,
} from "./feishu-conversation-store.js";
import {
  normalizeFeishuInboxSnapshot,
  type FeishuInboxSnapshot,
} from "./feishu-inbox.js";
import { SessionInsightPersistence } from "./session-insight-persistence.js";
import type { SessionCockpitSnapshot } from "./session-cockpit.js";
import type { SessionChangeIndexSnapshot } from "./session-change-index.js";
import {
  USAGE_HISTORY_SUPPLEMENT_MAX_FILE_BYTES,
  normalizeUsageHistorySupplement,
  type UsageHistorySupplementSnapshot,
} from "./usage-history-supplement.js";

const RECENT_HISTORY_CHUNK_BYTES = 256 * 1024;
const RECENT_HISTORY_MAX_BYTES = 32 * 1024 * 1024;

function ensureDirectory(targetPath: string): void {
  fs.mkdirSync(targetPath, { recursive: true });
}

function readJsonFile<T>(filePath: string, fallback: T): T {
  try {
    if (!fs.existsSync(filePath)) {
      return fallback;
    }

    const content = fs.readFileSync(filePath, "utf-8").trim();
    if (content.length === 0) {
      return fallback;
    }

    return JSON.parse(content) as T;
  } catch {
    // 历史文件损坏时先降级为空，避免单个文件拖垮整个网关启动。
    return fallback;
  }
}

/** 用量快照最小写盘间隔：异常退出时最多丢失这段时间内的增量。 */
const USAGE_SNAPSHOT_WRITE_INTERVAL_MS = 2_000;
/** sessions.json 合并节流间隔：降低高频状态变更的整文件写放大。 */
const SESSIONS_WRITE_INTERVAL_MS = 2_000;
const ARCHIVABLE_SESSION_STATUSES = new Set<RemoteSession["status"]>([
  "completed",
  "failed",
  "cancelled",
]);

export const HOT_SESSION_COMPACT_AGE_DAYS = 7;
export const HOT_SESSION_PROMPT_MAX_CHARS = 500;
export const HOT_SESSION_TITLE_MAX_CHARS = 120;

function truncateHotField(value: string | undefined, maxChars: number): string | undefined {
  if (typeof value !== "string" || value.length <= maxChars) return value;
  return `${value.slice(0, maxChars - 1)}…`;
}

/** 对超过 7 天的非受保护终态热会话截断超长 prompt/latestPrompt/title，降低 sessions.json 体积。 */
export function compactHotSessionSummary(
  session: RemoteSession,
  options: {
    protectedSessionIds: ReadonlySet<string>;
    compactAgeDays?: number;
    nowMs?: number;
  },
): RemoteSession | undefined {
  if (!ARCHIVABLE_SESSION_STATUSES.has(session.status)) return undefined;
  if (options.protectedSessionIds.has(session.id)) return undefined;
  const updatedMs = Date.parse(session.lastUpdatedAt || session.finishedAt || session.createdAt || "");
  const compactAgeDays = Math.max(1, options.compactAgeDays ?? HOT_SESSION_COMPACT_AGE_DAYS);
  const compactCutoffMs = (options.nowMs ?? Date.now()) - compactAgeDays * 24 * 60 * 60 * 1_000;
  if (!Number.isFinite(updatedMs) || updatedMs >= compactCutoffMs) return undefined;

  const nextPrompt = truncateHotField(session.prompt, HOT_SESSION_PROMPT_MAX_CHARS);
  const nextLatestPrompt = truncateHotField(session.latestPrompt, HOT_SESSION_PROMPT_MAX_CHARS);
  const nextTitle = truncateHotField(session.title, HOT_SESSION_TITLE_MAX_CHARS);
  if (
    nextPrompt === session.prompt
    && nextLatestPrompt === session.latestPrompt
    && nextTitle === session.title
  ) {
    return undefined;
  }
  return {
    ...session,
    ...(nextPrompt !== undefined ? { prompt: nextPrompt } : {}),
    ...(nextLatestPrompt !== undefined ? { latestPrompt: nextLatestPrompt } : {}),
    ...(nextTitle !== undefined ? { title: nextTitle } : {}),
  };
}

function collectSessionIdsFromJson(value: unknown, target: Set<string>, depth = 0): void {
  if (depth > 4 || !value || typeof value !== "object") return;
  if (Array.isArray(value)) {
    for (const item of value) collectSessionIdsFromJson(item, target, depth + 1);
    return;
  }
  const record = value as Record<string, unknown>;
  if (typeof record.sessionId === "string" && record.sessionId.trim()) {
    target.add(record.sessionId.trim());
  }
  for (const child of Object.values(record)) {
    if (child && typeof child === "object") {
      collectSessionIdsFromJson(child, target, depth + 1);
    }
  }
}

/** 扫描全部协作群 member-sessions.json 与 TaskBot chat 索引，收集必须受冷归档保护的会话 ID。 */
export function collectProtectedSessionIds(dataDirectoryPath: string): Set<string> {
  const protectedIds = new Set<string>();
  const botgroupsDir = path.join(dataDirectoryPath, "botgroups");
  if (fs.existsSync(botgroupsDir)) {
    for (const entry of fs.readdirSync(botgroupsDir, { withFileTypes: true })) {
      if (!entry.isDirectory() || entry.name.startsWith("_")) continue;
      const memberSessionsPath = path.join(botgroupsDir, entry.name, "member-sessions.json");
      if (!fs.existsSync(memberSessionsPath)) continue;
      collectSessionIdsFromJson(readJsonFile<unknown>(memberSessionsPath, {}), protectedIds);
    }
  }
  const taskbotsDir = path.join(dataDirectoryPath, "taskbots");
  if (fs.existsSync(taskbotsDir)) {
    for (const entry of fs.readdirSync(taskbotsDir, { withFileTypes: true })) {
      if (!entry.isDirectory() || entry.name.startsWith("_")) continue;
      const chatDir = path.join(taskbotsDir, entry.name, "chat");
      if (!fs.existsSync(chatDir)) continue;
      for (const chatFile of fs.readdirSync(chatDir, { withFileTypes: true })) {
        if (!chatFile.isFile() || !chatFile.name.endsWith(".json")) continue;
        collectSessionIdsFromJson(
          readJsonFile<unknown>(path.join(chatDir, chatFile.name), {}),
          protectedIds,
        );
      }
    }
  }
  return protectedIds;
}

function writeSecureJsonFile(filePath: string, payload: unknown): void {
  ensureDirectory(path.dirname(filePath));
  const temporaryPath = `${filePath}.${process.pid}.tmp`;
  try {
    fs.writeFileSync(
      temporaryPath,
      JSON.stringify(payload, null, 2),
      { encoding: "utf-8", mode: 0o600 },
    );
    fs.renameSync(temporaryPath, filePath);
    try {
      fs.chmodSync(filePath, 0o600);
    } catch {
      // 部分文件系统不支持 chmod，仍保留已完成的原子写入结果。
    }
  } finally {
    fs.rmSync(temporaryPath, { force: true });
  }
}

function safeFileName(sessionId: string): string {
  return encodeURIComponent(sessionId);
}

export class GatewayPersistence {
  private readonly batch = new PersistenceBatch();

  flushPendingWrites() { return this.batch.flush(); }

  private read<T>(file: string, fallback: T): T {
    return this.batch.read(file, fallback, readJsonFile);
  }

  private readonly eventsDirectoryPath: string;
  private readonly approvalsDirectoryPath: string;
  private readonly inputRequestsDirectoryPath: string;
  private readonly approvalRulesFilePath: string;
  private readonly boardDevicesFilePath: string;
  private readonly claudeCodeConfigFilePath: string;
  private readonly codexProviderConfigFilePath: string;
  private readonly codexImportSyncCursorFilePath: string;
  private readonly usageHistorySupplementFilePath: string;
  private readonly schedulesFilePath: string;
  private readonly scheduleDraftsFilePath: string;
  private readonly notificationChannelsFilePath: string;
  private readonly channelPluginStatesFilePath: string;
  private readonly feishuConversationMappingsFilePath: string;
  private readonly feishuInboxFilePath: string;
  private readonly feishuApprovalSecretFilePath: string;
  private readonly providersFilePath: string;
  private readonly sessionInsights: SessionInsightPersistence;
  private readonly segmentedEventHistory: SegmentedEventHistoryStore;
  private readonly sessionHistoryMigrator: SessionHistoryMigrator;
  private readonly eventHistoryRetentionDryRun: boolean;
  private readonly eventHistoryRetentionScanIntervalMs: number;
  private readonly sessionsWriter: DeferredSqliteWrite<RemoteSession[]>;
  private sessionsDb?: SessionsSqlite;
  private schedulesDb?: SchedulesSqlite;
  private closing?: Promise<void>;
  private sessionRows() { return (this.sessionsDb ??= new SessionsSqlite(this.dataDirectoryPath)).rows; }
  private scheduleRows() { return this.schedulesDb ??= new SchedulesSqlite(this.dataDirectoryPath); }
  private sessionsArchiveInFlight?: Promise<{
    archivedCount: number;
    compactedCount: number;
    remainingCount: number;
    archiveFiles: string[];
  }>;
  // 用量快照在每条 token 事件上都会变化，节流后异步写盘，避免同步全量重写阻塞主线程。
  private ledger?: UsageLedgerSqlite;
  private lastEventHistoryRetentionScanAtMs = 0;
  private eventHistoryRetentionInFlight?: Promise<EventHistoryRetentionExecutionResult>;

  constructor(
    private readonly dataDirectoryPath: string,
    options: {
      sessionsWriteIntervalMs?: number;
      eventHistoryRetention?: Partial<EventHistoryRetentionPolicy> & {
        scanIntervalMs?: number;
        dryRun?: boolean;
      };
    } = {},
  ) {
    this.eventsDirectoryPath = path.join(this.dataDirectoryPath, "events");
    this.approvalsDirectoryPath = path.join(
      this.dataDirectoryPath,
      "approvals",
    );
    this.inputRequestsDirectoryPath = path.join(
      this.dataDirectoryPath,
      "input-requests",
    );
    this.approvalRulesFilePath = path.join(
      this.dataDirectoryPath,
      "approval-rules.json",
    );
    this.boardDevicesFilePath = path.join(
      this.dataDirectoryPath,
      "boards.json",
    );
    this.claudeCodeConfigFilePath = path.join(
      this.dataDirectoryPath,
      "claude-code-config.json",
    );
    this.codexProviderConfigFilePath = path.join(
      this.dataDirectoryPath,
      "codex-provider-config.json",
    );
    this.codexImportSyncCursorFilePath = path.join(
      this.dataDirectoryPath,
      "codex-import-sync-cursors.json",
    );
    this.usageHistorySupplementFilePath = path.join(
      this.dataDirectoryPath,
      "usage-history-supplement.json",
    );
    this.schedulesFilePath = path.join(
      this.dataDirectoryPath,
      "schedules.json",
    );
    this.scheduleDraftsFilePath = path.join(
      this.dataDirectoryPath,
      "schedule-drafts.json",
    );
    this.notificationChannelsFilePath = path.join(
      this.dataDirectoryPath,
      "notification-channels.json",
    );
    this.channelPluginStatesFilePath = path.join(
      this.dataDirectoryPath,
      "channel-plugins.json",
    );
    this.feishuConversationMappingsFilePath = path.join(
      this.dataDirectoryPath,
      "feishu-conversations.json",
    );
    this.feishuInboxFilePath = path.join(
      this.dataDirectoryPath,
      "feishu-inbox.json",
    );
    this.feishuApprovalSecretFilePath = path.join(
      this.dataDirectoryPath,
      "feishu-approval-secret.json",
    );
    this.providersFilePath = path.join(
      this.dataDirectoryPath,
      "providers.json",
    );
    this.sessionInsights = new SessionInsightPersistence(this.dataDirectoryPath);
    this.segmentedEventHistory = new SegmentedEventHistoryStore(
      this.dataDirectoryPath,
      { retentionPolicy: options.eventHistoryRetention },
    );
    this.eventHistoryRetentionDryRun =
      options.eventHistoryRetention?.dryRun !== false;
    this.eventHistoryRetentionScanIntervalMs = Math.max(
      0,
      Math.floor(options.eventHistoryRetention?.scanIntervalMs ?? 6 * 60 * 60 * 1_000),
    );
    this.sessionHistoryMigrator = new SessionHistoryMigrator(
      this.dataDirectoryPath,
      this.segmentedEventHistory,
    );
    this.sessionsWriter = new DeferredSqliteWrite(
      Math.max(0, Math.floor(options.sessionsWriteIntervalMs ?? SESSIONS_WRITE_INTERVAL_MS)),
      rows => this.sessionRows().save(rows),
    );

    ensureDirectory(this.dataDirectoryPath);
    ensureDirectory(this.eventsDirectoryPath);
    ensureDirectory(this.approvalsDirectoryPath);
    ensureDirectory(this.inputRequestsDirectoryPath);
  }

  loadSessions(): RemoteSession[] {
    return this.sessionRows().load();
  }

  saveSessions(sessions: RemoteSession[]): void {
    this.sessionsWriter.markDirty(() => sessions);
  }

  async flushSessions(): Promise<void> {
    this.sessionsWriter.flush();
  }

  /**
   * 带引用保护的冷会话归档与 7 天终态热摘要瘦身（单飞防并发写冲突）：
   * - 仅归档终态（completed/failed/cancelled）、lastUpdatedAt 早于 maxAgeDays 且不在 protectedSessionIds 的会话；
   * - 同步对留存热列表中终态且超过 7 天、不在 protectedSessionIds 的会话截断 prompt/latestPrompt（≤500）与 title（≤120）；
   * - 严禁触碰活跃会话、7 天内会话或任何受保护引用会话。
   */
  archiveStaleSessions(input: {
    maxAgeDays?: number;
    compactAgeDays?: number;
    protectedSessionIds: ReadonlySet<string>;
    nowMs?: number;
    getCurrentSessions?: () => RemoteSession[];
    onPruned?: (
      archivedIds: ReadonlySet<string>,
      isStillEligible: (session: RemoteSession) => boolean,
    ) => number | void;
    onCompacted?: (
      compactor: (session: RemoteSession) => RemoteSession | undefined,
    ) => number | void;
  }): Promise<{ archivedCount: number; compactedCount: number; remainingCount: number; archiveFiles: string[] }> {
    if (this.sessionsArchiveInFlight) {
      return this.sessionsArchiveInFlight;
    }
    const task = this.runArchiveStaleSessions(input).finally(() => {
      if (this.sessionsArchiveInFlight === task) {
        this.sessionsArchiveInFlight = undefined;
      }
    });
    this.sessionsArchiveInFlight = task;
    return task;
  }

  private async runArchiveStaleSessions(input: {
    maxAgeDays?: number;
    compactAgeDays?: number;
    protectedSessionIds: ReadonlySet<string>;
    nowMs?: number;
    getCurrentSessions?: () => RemoteSession[];
    onPruned?: (
      archivedIds: ReadonlySet<string>,
      isStillEligible: (session: RemoteSession) => boolean,
    ) => number | void;
    onCompacted?: (
      compactor: (session: RemoteSession) => RemoteSession | undefined,
    ) => number | void;
  }): Promise<{ archivedCount: number; compactedCount: number; remainingCount: number; archiveFiles: string[] }> {
    await this.flushSessions();
    // 以下命令从读取实时快照到 markDirty 回写之间不得插入 await，确保零竞态窗口。
    const sessions = input.getCurrentSessions ? input.getCurrentSessions() : this.loadSessions();
    const nowMs = input.nowMs ?? Date.now();
    const maxAgeDays = Math.max(1, input.maxAgeDays ?? 30);
    const cutoffMs = nowMs - maxAgeDays * 24 * 60 * 60 * 1_000;
    const isStillEligible = (session: RemoteSession): boolean => {
      const updatedMs = Date.parse(session.lastUpdatedAt || session.finishedAt || session.createdAt || "");
      return (
        ARCHIVABLE_SESSION_STATUSES.has(session.status)
        && !input.protectedSessionIds.has(session.id)
        && Number.isFinite(updatedMs)
        && updatedMs < cutoffMs
      );
    };

    const toArchive: RemoteSession[] = [];
    for (const session of sessions) {
      if (isStillEligible(session)) {
        toArchive.push(session);
      }
    }

    const archiveFiles: string[] = [];
    let archivedCount = 0;
    const archivedIds = new Set<string>();
    if (toArchive.length > 0) {
      const byMonth = new Map<string, RemoteSession[]>();
      for (const session of toArchive) {
        const updatedMs = Date.parse(session.lastUpdatedAt || session.finishedAt || session.createdAt || "");
        const ym = new Date(updatedMs).toISOString().slice(0, 7).replace("-", "");
        const bucket = byMonth.get(ym);
        if (bucket) bucket.push(session);
        else byMonth.set(ym, [session]);
      }

      for (const [ym, items] of byMonth.entries()) {
        const archivePath = path.join(this.dataDirectoryPath, `sessions-archive-${ym}.json`);
        const existing = readJsonFile<RemoteSession[]>(archivePath, []);
        const mergedById = new Map<string, RemoteSession>();
        for (const row of existing) {
          if (row?.id) mergedById.set(row.id, row);
        }
        for (const row of items) {
          const prev = mergedById.get(row.id);
          if (!prev || Date.parse(row.lastUpdatedAt || "") >= Date.parse(prev.lastUpdatedAt || "")) {
            mergedById.set(row.id, row);
          }
        }
        writeSecureJsonFile(archivePath, [...mergedById.values()]);
        archiveFiles.push(archivePath);
      }

      for (const session of toArchive) archivedIds.add(session.id);
      const prunedCount = input.onPruned?.(archivedIds, isStillEligible);
      archivedCount = typeof prunedCount === "number" ? prunedCount : toArchive.length;
    }

    const compactor = (session: RemoteSession) =>
      compactHotSessionSummary(session, {
        protectedSessionIds: input.protectedSessionIds,
        compactAgeDays: input.compactAgeDays,
        nowMs,
      });

    let compactedCount = 0;
    let latestRemaining: RemoteSession[];
    if (input.onCompacted) {
      const count = input.onCompacted(compactor);
      compactedCount = typeof count === "number" ? count : 0;
      latestRemaining = input.getCurrentSessions
        ? input.getCurrentSessions()
        : sessions.filter((session) => !archivedIds.has(session.id));
    } else {
      const baseRemaining = input.getCurrentSessions
        ? input.getCurrentSessions()
        : sessions.filter((session) => !archivedIds.has(session.id));
      latestRemaining = baseRemaining.map((session) => {
        const compacted = compactor(session);
        if (compacted) {
          compactedCount += 1;
          return compacted;
        }
        return session;
      });
    }

    if (archivedCount === 0 && compactedCount === 0) {
      return { archivedCount: 0, compactedCount: 0, remainingCount: latestRemaining.length, archiveFiles: [] };
    }

    this.sessionsWriter.markDirty(() => latestRemaining);
    await this.flushSessions();
    return { archivedCount, compactedCount, remainingCount: latestRemaining.length, archiveFiles };
  }

  loadSessionCockpit(sessionId: string): SessionCockpitSnapshot | undefined {
    return this.sessionInsights.loadCockpit(sessionId);
  }

  saveSessionCockpit(
    sessionId: string,
    snapshot: SessionCockpitSnapshot,
  ): void {
    this.sessionInsights.saveCockpit(sessionId, snapshot);
  }

  loadSessionChangeIndex(
    sessionId: string,
  ): SessionChangeIndexSnapshot | undefined {
    return this.sessionInsights.loadChangeIndex(sessionId);
  }

  saveSessionChangeIndex(
    sessionId: string,
    snapshot: SessionChangeIndexSnapshot,
  ): void {
    this.sessionInsights.saveChangeIndex(sessionId, snapshot);
  }

  loadSessionDiff(sessionId: string, filePath: string): string | undefined {
    return this.sessionInsights.loadDiff(sessionId, filePath);
  }

  saveSessionDiff(sessionId: string, filePath: string, diff: string): void {
    this.sessionInsights.saveDiff(sessionId, filePath, diff);
  }

  flushSessionInsights(sessionId?: string): Promise<void> {
    return this.sessionInsights.flush(sessionId);
  }

  deleteSessionInsights(sessionId: string): Promise<void> {
    return this.sessionInsights.delete(sessionId);
  }

  loadRecentSessionHistory(
    sessionId: string,
    maxRounds: number,
  ): SessionTimelineEntry[] {
    const segmentedEntries =
      this.segmentedEventHistory.loadRecentConversationEntries(
        sessionId,
        maxRounds,
      );
    if (this.segmentedEventHistory.hasActiveHistory(sessionId)) {
      return segmentedEntries;
    }
    const legacyEntries = this.loadLegacyRecentSessionHistory(
      sessionId,
      maxRounds,
    );
    return trimSessionTimelineEntriesToRecentRounds(
      mergeSessionHistoryEntries(legacyEntries, segmentedEntries),
      maxRounds,
    );
  }

  private loadLegacyRecentSessionHistory(
    sessionId: string,
    maxRounds: number,
  ): SessionTimelineEntry[] {
    if (maxRounds <= 0) {
      return [];
    }

    const filePath = path.join(
      this.eventsDirectoryPath,
      `${safeFileName(sessionId)}.jsonl`,
    );
    if (!fs.existsSync(filePath)) {
      return [];
    }

    let fd: number | undefined;
    try {
      const stat = fs.statSync(filePath);
      if (stat.size <= 0) {
        return [];
      }

      fd = fs.openSync(filePath, "r");
      let position = stat.size;
      let totalBytes = 0;
      const chunks: Buffer[] = [];

      while (position > 0 && totalBytes < RECENT_HISTORY_MAX_BYTES) {
        const nextBytes = Math.min(
          RECENT_HISTORY_CHUNK_BYTES,
          position,
          RECENT_HISTORY_MAX_BYTES - totalBytes,
        );
        position -= nextBytes;

        const buffer = Buffer.allocUnsafe(nextBytes);
        const bytesRead = fs.readSync(fd, buffer, 0, nextBytes, position);
        if (bytesRead <= 0) {
          break;
        }

        totalBytes += bytesRead;
        chunks.unshift(
          bytesRead === nextBytes ? buffer : buffer.subarray(0, bytesRead),
        );

        const entries = parseTailSessionHistory(
          Buffer.concat(chunks, totalBytes),
          sessionId,
          position > 0,
        );
        if (hasEnoughRecentConversationRounds(entries, maxRounds)) {
          return trimSessionTimelineEntriesToRecentRounds(entries, maxRounds);
        }
      }

      const entries = parseTailSessionHistory(
        Buffer.concat(chunks, totalBytes),
        sessionId,
        position > 0,
      );
      return trimSessionTimelineEntriesToRecentRounds(entries, maxRounds);
    } catch {
      return [];
    } finally {
      if (fd !== undefined) {
        try {
          fs.closeSync(fd);
        } catch {
          // 关闭失败不影响历史读取降级结果。
        }
      }
    }
  }

  async loadSessionHistorySnapshot(
    sessionId: string, maxEntries: number, cursor: HistoryReadCursor,
  ): Promise<SessionTimelineEntry[]> {
    const name = safeFileName(sessionId);
    return readHistoryBackward(
      path.join(this.eventsDirectoryPath, name),
      path.join(path.dirname(this.eventsDirectoryPath), "events-backup", name),
      maxEntries, cursor, path.join(this.eventsDirectoryPath, `${name}.jsonl`),
    );
  }

  async loadRecentSessionHistoryAsync(sessionId: string, maxRounds: number): Promise<SessionTimelineEntry[]> {
    const name = safeFileName(sessionId);
    return readHistoryBackward(
      path.join(this.eventsDirectoryPath, name),
      path.join(path.dirname(this.eventsDirectoryPath), "events-backup", name),
      Infinity, {}, path.join(this.eventsDirectoryPath, `${name}.jsonl`), maxRounds,
    );
  }

  loadRecentSessionHistoryEntries(
    sessionId: string,
    maxEntries: number,
  ): SessionTimelineEntry[] {
    const segmentedEntries = this.segmentedEventHistory.loadRecentEntries(
      sessionId,
      maxEntries,
    );
    if (this.segmentedEventHistory.hasActiveHistory(sessionId)) {
      return segmentedEntries;
    }
    const legacyEntries = this.loadLegacyRecentSessionHistoryEntries(
      sessionId,
      maxEntries,
    );
    return trimSessionTimelineEntriesToRecentTimestampBoundary(
      mergeSessionHistoryEntries(legacyEntries, segmentedEntries),
      maxEntries,
    );
  }

  hasArchivedSessionHistory(sessionId: string): boolean {
    return this.segmentedEventHistory.hasArchivedHistory(sessionId);
  }

  private loadLegacyRecentSessionHistoryEntries(
    sessionId: string,
    maxEntries: number,
  ): SessionTimelineEntry[] {
    if (maxEntries <= 0) {
      return [];
    }

    const filePath = path.join(
      this.eventsDirectoryPath,
      `${safeFileName(sessionId)}.jsonl`,
    );
    if (!fs.existsSync(filePath)) {
      return [];
    }

    let fd: number | undefined;
    try {
      const stat = fs.statSync(filePath);
      if (stat.size <= 0) {
        return [];
      }

      fd = fs.openSync(filePath, "r");
      let position = stat.size;
      let totalBytes = 0;
      const chunks: Buffer[] = [];
      let entries: SessionTimelineEntry[] = [];

      while (
        position > 0
        && shouldContinueRecentHistoryTailScan(
          entries,
          maxEntries,
          totalBytes,
        )
      ) {
        const chunkBudget =
          totalBytes < RECENT_HISTORY_MAX_BYTES
            ? RECENT_HISTORY_MAX_BYTES - totalBytes
            : RECENT_HISTORY_CHUNK_BYTES;
        const nextBytes = Math.min(
          RECENT_HISTORY_CHUNK_BYTES,
          position,
          chunkBudget,
        );
        position -= nextBytes;

        const buffer = Buffer.allocUnsafe(nextBytes);
        const bytesRead = fs.readSync(fd, buffer, 0, nextBytes, position);
        if (bytesRead <= 0) {
          break;
        }

        totalBytes += bytesRead;
        chunks.unshift(
          bytesRead === nextBytes ? buffer : buffer.subarray(0, bytesRead),
        );

        entries = parseTailSessionHistory(
          Buffer.concat(chunks, totalBytes),
          sessionId,
          position > 0,
        );
        const recentEntries =
          trimSessionTimelineEntriesToRecentTimestampBoundary(
            entries,
            maxEntries,
          );
        if (
          entries.length >= maxEntries
          && recentEntries.length < entries.length
        ) {
          return recentEntries;
        }
      }

      return trimSessionTimelineEntriesToRecentTimestampBoundary(
        entries,
        maxEntries,
      );
    } catch {
      return [];
    } finally {
      if (fd !== undefined) {
        try {
          fs.closeSync(fd);
        } catch {
          // 关闭失败不影响历史读取降级结果。
        }
      }
    }
  }

  loadRecentSessionHistoryEntriesBefore(
    sessionId: string,
    maxEntries: number,
    beforeTimestamp: string,
  ): SessionTimelineEntry[] {
    const segmentedEntries =
      this.segmentedEventHistory.loadRecentEntriesBefore(
        sessionId,
        maxEntries,
        beforeTimestamp,
      );
    if (this.segmentedEventHistory.hasActiveHistory(sessionId)) {
      return segmentedEntries;
    }
    const legacyEntries = this.loadLegacyRecentSessionHistoryEntriesBefore(
      sessionId,
      maxEntries,
      beforeTimestamp,
    );
    return trimSessionTimelineEntriesToRecentTimestampBoundary(
      mergeSessionHistoryEntries(legacyEntries, segmentedEntries),
      maxEntries,
    );
  }

  private loadLegacyRecentSessionHistoryEntriesBefore(
    sessionId: string,
    maxEntries: number,
    beforeTimestamp: string,
  ): SessionTimelineEntry[] {
    if (maxEntries <= 0) {
      return [];
    }

    const beforeMs = Date.parse(beforeTimestamp);
    if (!Number.isFinite(beforeMs)) {
      return this.loadLegacyRecentSessionHistoryEntries(sessionId, maxEntries);
    }

    const filePath = path.join(
      this.eventsDirectoryPath,
      `${safeFileName(sessionId)}.jsonl`,
    );
    if (!fs.existsSync(filePath)) {
      return [];
    }

    let fd: number | undefined;
    try {
      const stat = fs.statSync(filePath);
      if (stat.size <= 0) {
        return [];
      }

      fd = fs.openSync(filePath, "r");
      let position = stat.size;
      let totalBytes = 0;
      const chunks: Buffer[] = [];
      let entries: SessionTimelineEntry[] = [];

      while (
        position > 0
        && shouldContinueRecentHistoryTailScan(
          entries,
          maxEntries,
          totalBytes,
        )
      ) {
        const chunkBudget =
          totalBytes < RECENT_HISTORY_MAX_BYTES
            ? RECENT_HISTORY_MAX_BYTES - totalBytes
            : RECENT_HISTORY_CHUNK_BYTES;
        const nextBytes = Math.min(
          RECENT_HISTORY_CHUNK_BYTES,
          position,
          chunkBudget,
        );
        position -= nextBytes;

        const buffer = Buffer.allocUnsafe(nextBytes);
        const bytesRead = fs.readSync(fd, buffer, 0, nextBytes, position);
        if (bytesRead <= 0) {
          break;
        }

        totalBytes += bytesRead;
        chunks.unshift(
          bytesRead === nextBytes ? buffer : buffer.subarray(0, bytesRead),
        );

        entries = filterEntriesBefore(
          parseTailSessionHistory(
            Buffer.concat(chunks, totalBytes),
            sessionId,
            position > 0,
          ),
          beforeMs,
        );
        const recentEntries =
          trimSessionTimelineEntriesToRecentTimestampBoundary(
            entries,
            maxEntries,
          );
        if (
          entries.length >= maxEntries
          && recentEntries.length < entries.length
        ) {
          return recentEntries;
        }
      }

      return trimSessionTimelineEntriesToRecentTimestampBoundary(
        entries,
        maxEntries,
      );
    } catch {
      return [];
    } finally {
      if (fd !== undefined) {
        try {
          fs.closeSync(fd);
        } catch {
          // 关闭失败不影响历史读取降级结果。
        }
      }
    }
  }

  loadRecentSessionHistoryEntriesAfter(
    sessionId: string,
    maxEntries: number,
    afterTimestamp: string,
  ): SessionTimelineEntry[] {
    const segmentedEntries =
      this.segmentedEventHistory.loadRecentEntriesAfter(
        sessionId,
        maxEntries,
        afterTimestamp,
      );
    if (this.segmentedEventHistory.hasActiveHistory(sessionId)) {
      return segmentedEntries;
    }
    const legacyEntries = this.loadLegacyRecentSessionHistoryEntriesAfter(
      sessionId,
      maxEntries,
      afterTimestamp,
    );
    return trimSessionTimelineEntriesToRecentTimestampBoundary(
      mergeSessionHistoryEntries(legacyEntries, segmentedEntries),
      maxEntries,
    );
  }

  private loadLegacyRecentSessionHistoryEntriesAfter(
    sessionId: string,
    maxEntries: number,
    afterTimestamp: string,
  ): SessionTimelineEntry[] {
    if (maxEntries <= 0) {
      return [];
    }

    const parsedAfter = parseAfterCursor(afterTimestamp);
    if (!parsedAfter) {
      return this.loadLegacyRecentSessionHistoryEntries(sessionId, maxEntries);
    }
    const afterMs = parsedAfter.timestampMs;
    const includeBoundary = parsedAfter.sameMsOffset !== undefined;

    const filePath = path.join(
      this.eventsDirectoryPath,
      `${safeFileName(sessionId)}.jsonl`,
    );
    if (!fs.existsSync(filePath)) {
      return [];
    }

    let fd: number | undefined;
    try {
      const stat = fs.statSync(filePath);
      if (stat.size <= 0) {
        return [];
      }

      fd = fs.openSync(filePath, "r");
      let position = stat.size;
      let totalBytes = 0;
      const chunks: Buffer[] = [];
      let scannedEntries: SessionTimelineEntry[] = [];
      let entries: SessionTimelineEntry[] = [];

      while (
        position > 0
        && shouldContinueRecentHistoryTailScan(
          entries,
          maxEntries,
          totalBytes,
        )
      ) {
        const chunkBudget =
          totalBytes < RECENT_HISTORY_MAX_BYTES
            ? RECENT_HISTORY_MAX_BYTES - totalBytes
            : RECENT_HISTORY_CHUNK_BYTES;
        const nextBytes = Math.min(
          RECENT_HISTORY_CHUNK_BYTES,
          position,
          chunkBudget,
        );
        position -= nextBytes;

        const buffer = Buffer.allocUnsafe(nextBytes);
        const bytesRead = fs.readSync(fd, buffer, 0, nextBytes, position);
        if (bytesRead <= 0) {
          break;
        }

        totalBytes += bytesRead;
        chunks.unshift(
          bytesRead === nextBytes ? buffer : buffer.subarray(0, bytesRead),
        );

        scannedEntries = parseTailSessionHistory(
          Buffer.concat(chunks, totalBytes),
          sessionId,
          position > 0,
        );
        entries = filterEntriesAfter(scannedEntries, afterMs, includeBoundary);
        const recentEntries =
          trimSessionTimelineEntriesToRecentTimestampBoundary(
            entries,
            maxEntries,
          );
        if (
          entries.length >= maxEntries
          && recentEntries.length < entries.length
        ) {
          return recentEntries;
        }

        // 事件文件按追加顺序写入。倒读时一旦扫到游标及更早事件，
        // 更旧的数据不可能再包含新增事件，可以直接结束增量查询。
        if (hasReachedTimelineCursor(scannedEntries, afterMs, includeBoundary)) {
          return recentEntries;
        }
      }

      return trimSessionTimelineEntriesToRecentTimestampBoundary(
        entries,
        maxEntries,
      );
    } catch {
      return [];
    } finally {
      if (fd !== undefined) {
        try {
          fs.closeSync(fd);
        } catch {
          // 关闭失败不影响历史读取降级结果。
        }
      }
    }
  }

  async *streamSessionHistory(sessionId: string): AsyncGenerator<SessionTimelineEntry> {
    await this.flushSessionHistory(sessionId);
    yield* this.segmentedEventHistory.streamEntries(sessionId);
  }

  appendSessionHistory(sessionId: string, entry: SessionTimelineEntry): void {
    this.sessionHistoryMigrator.append(sessionId, entry);
  }

  flushSessionHistory(sessionId?: string): Promise<void> {
    return this.sessionHistoryMigrator.flush(sessionId);
  }

  async closeSessionHistories(): Promise<void> {
    await this.sessionHistoryMigrator.flush();
    await this.segmentedEventHistory.close();
  }

  async runEventHistoryRetentionMaintenance(
    options: { force?: boolean; nowMs?: number } = {},
  ): Promise<EventHistoryRetentionExecutionResult | undefined> {
    const nowMs = options.nowMs ?? Date.now();
    if (
      options.force !== true
      && this.lastEventHistoryRetentionScanAtMs > 0
      && nowMs - this.lastEventHistoryRetentionScanAtMs
        < this.eventHistoryRetentionScanIntervalMs
    ) {
      return undefined;
    }
    if (this.eventHistoryRetentionInFlight) {
      return this.eventHistoryRetentionInFlight;
    }

    this.lastEventHistoryRetentionScanAtMs = nowMs;
    const task = this.segmentedEventHistory.applyRetention({
      execute: !this.eventHistoryRetentionDryRun,
      nowMs,
    });
    this.eventHistoryRetentionInFlight = task;
    try {
      return await task;
    } finally {
      if (this.eventHistoryRetentionInFlight === task) {
        this.eventHistoryRetentionInFlight = undefined;
      }
    }
  }

  startSessionHistoryMigration(): void {
    this.sessionHistoryMigrator.start();
  }

  deleteSessionHistory(sessionId: string): void {
    this.sessionHistoryMigrator.cancel(sessionId);
    this.segmentedEventHistory.delete(sessionId);
    const filePath = path.join(
      this.eventsDirectoryPath,
      `${safeFileName(sessionId)}.jsonl`,
    );
    if (fs.existsSync(filePath)) {
      fs.rmSync(filePath, { force: true });
    }
  }

  loadApprovals(): ApprovalRequest[] {
    return this.loadDirectoryJsonFiles<ApprovalRequest>(
      this.approvalsDirectoryPath,
    );
  }

  saveApprovalsBySession(
    sessionId: string,
    approvals: ApprovalRequest[],
  ): void {
    const filePath = path.join(
      this.approvalsDirectoryPath,
      `${safeFileName(sessionId)}.json`,
    );
    this.batch.put(filePath, approvals);
  }

  deleteApprovalsBySession(sessionId: string): void {
    const filePath = path.join(
      this.approvalsDirectoryPath,
      `${safeFileName(sessionId)}.json`,
    );
    this.batch.put(filePath, undefined);
  }

  loadApprovalRules(): ApprovalRule[] {
    return this.read<ApprovalRule[]>(this.approvalRulesFilePath, []);
  }

  saveApprovalRules(rules: ApprovalRule[]): void {
    this.batch.put(this.approvalRulesFilePath, rules);
  }

  loadBoardDevices(): BoardDevice[] {
    return this.read<BoardDevice[]>(this.boardDevicesFilePath, []);
  }

  saveBoardDevices(devices: BoardDevice[]): void {
    this.batch.put(this.boardDevicesFilePath, devices);
  }

  loadClaudeCodeConfig(): StoredClaudeCodeConfig | undefined {
    return this.read<StoredClaudeCodeConfig | undefined>(
      this.claudeCodeConfigFilePath,
      undefined,
    );
  }

  ensureClaudeCodeConfig(config: StoredClaudeCodeConfig): void {
    if (this.batch.has(this.claudeCodeConfigFilePath) || fs.existsSync(this.claudeCodeConfigFilePath)) {
      return;
    }

    this.saveClaudeCodeConfig(config);
  }

  saveClaudeCodeConfig(config: StoredClaudeCodeConfig): void {
    this.batch.put(this.claudeCodeConfigFilePath, config);
  }

  loadCodexProviderConfig(): StoredCodexProviderConfig | undefined {
    return this.read<StoredCodexProviderConfig | undefined>(
      this.codexProviderConfigFilePath,
      undefined,
    );
  }

  ensureCodexProviderConfig(config: StoredCodexProviderConfig): void {
    if (this.batch.has(this.codexProviderConfigFilePath) || fs.existsSync(this.codexProviderConfigFilePath)) {
      return;
    }

    // 首次启动先落一个 Gateway 自己的配置文件，App 后续只读取这一份数据源。
    this.saveCodexProviderConfig(config);
  }

  saveCodexProviderConfig(config: StoredCodexProviderConfig): void {
    this.batch.put(this.codexProviderConfigFilePath, config);
  }

  // -- Unified Provider Configs ------------------------------------------

  loadProviderConfigs(): StoredProviderConfig[] {
    return this.read<StoredProviderConfig[]>(this.providersFilePath, []);
  }

  hasProviderConfigs(): boolean {
    return fs.existsSync(this.providersFilePath);
  }

  saveProviderConfigs(configs: StoredProviderConfig[]): void {
    writeSecureJsonFile(this.providersFilePath, configs);
  }

  openUsageLedger() {
    return this.ledger ??= new UsageLedgerSqlite(this.dataDirectoryPath, USAGE_SNAPSHOT_WRITE_INTERVAL_MS);
  }

  closeUsageLedger() {
    this.ledger?.close();
  }

  close(): Promise<void> {
    return this.closing ??= this.finishWrites();
  }

  private async finishWrites() {
    const errors: unknown[] = [];
    try { await this.flushPendingWrites(); } catch (error) { errors.push(error); }
    // 最后一轮同步刷盘与关闭之间不再让出事件循环。单库失败不能阻止其他库落盘。
    for (const run of [() => this.sessionsWriter.flush(), () => this.closeUsageLedger(),
      () => this.sessionsDb?.close(), () => this.schedulesDb?.close()]) {
      try { run(); } catch (error) { errors.push(error); }
    }
    if (errors.length) throw new AggregateError(errors, "Gateway 持久化关闭失败");
  }

  loadUsageHistorySupplement(): UsageHistorySupplementSnapshot | undefined {
    if (!fs.existsSync(this.usageHistorySupplementFilePath)) {
      return undefined;
    }
    try {
      const stat = fs.statSync(this.usageHistorySupplementFilePath);
      if (stat.size > USAGE_HISTORY_SUPPLEMENT_MAX_FILE_BYTES) {
        throw new Error(`文件超过 ${USAGE_HISTORY_SUPPLEMENT_MAX_FILE_BYTES} 字节上限`);
      }
      const parsed: unknown = JSON.parse(
        fs.readFileSync(this.usageHistorySupplementFilePath, "utf8"),
      );
      const normalized = normalizeUsageHistorySupplement(parsed);
      if (!normalized) {
        throw new Error("文件格式或版本不受支持");
      }
      return normalized;
    } catch (error) {
      // 历史补充只用于增强 Console 展示，异常时必须保持生产账本正常可用。
      console.warn(
        "[gateway] 历史用量补充快照读取失败，已回退生产账本:",
        error instanceof Error ? error.message : String(error),
      );
      return undefined;
    }
  }

  loadSessionTokenUsage(): SessionTokenUsageStoreSnapshot | undefined {
    return this.openUsageLedger().tokens().load();
  }

  saveSessionTokenUsage(snapshot: SessionTokenUsageStoreSnapshot): void {
    this.openUsageLedger().tokens().schedule(() => snapshot);
  }

  /** 高频路径使用：只记录取快照的 getter，节流后异步写盘。 */
  scheduleSessionTokenUsageSave(getSnapshot: () => SessionTokenUsageStoreSnapshot): void {
    this.openUsageLedger().tokens().schedule(getSnapshot);
  }

  /** 关停前写出节流窗口内尚未落盘的用量快照。 */
  flushUsageSnapshots(): Promise<void> {
    return Promise.all([
      Promise.resolve().then(() => this.ledger?.flush()),
      Promise.resolve().then(() => this.ledger?.tokens().flush()),
    ]).then(() => undefined);
  }

  loadSchedules(): ScheduleDefinition[] {
    return this.read<ScheduleDefinition[]>(this.schedulesFilePath, []);
  }

  saveSchedules(schedules: ScheduleDefinition[]): void {
    this.batch.put(this.schedulesFilePath, schedules);
  }

  loadScheduleDrafts(): ScheduleDraft[] {
    return this.read<ScheduleDraft[]>(this.scheduleDraftsFilePath, []);
  }

  saveScheduleDrafts(drafts: ScheduleDraft[]): void {
    this.batch.put(this.scheduleDraftsFilePath, drafts);
  }

  loadScheduleRuns(): ScheduleRun[] {
    return this.scheduleRows().runs.load();
  }

  saveScheduleRuns(runs: ScheduleRun[]): void {
    this.scheduleRows().runs.save(keepRecent(runs, ["succeeded", "failed", "cancelled", "skipped_busy"]));
  }

  loadNotificationOutbox(): NotificationOutboxEntry[] {
    return this.scheduleRows().outbox.load();
  }

  saveNotificationOutbox(entries: NotificationOutboxEntry[]): void {
    this.scheduleRows().outbox.save(keepRecent(entries, ["delivered", "abandoned"]));
  }

  loadNotificationChannels(): NotificationChannel[] {
    return this.read<NotificationChannel[]>(
      this.notificationChannelsFilePath,
      [],
    );
  }

  saveNotificationChannels(channels: NotificationChannel[]): void {
    this.batch.put(this.notificationChannelsFilePath, channels);
    try {
      fs.chmodSync(this.notificationChannelsFilePath, 0o600);
    } catch {
      // 通知渠道可能包含 iLink token；不支持 chmod 的文件系统保留原行为。
    }
  }

  loadChannelPluginStates(): InstalledChannelPluginState[] {
    return normalizeInstalledChannelPluginStates(
      this.read<unknown>(this.channelPluginStatesFilePath, []),
    );
  }

  saveChannelPluginStates(states: InstalledChannelPluginState[]): void {
    writeSecureJsonFile(
      this.channelPluginStatesFilePath,
      normalizeInstalledChannelPluginStates(states),
    );
  }

  loadFeishuConversationMappings(): FeishuConversationMapping[] {
    return normalizeFeishuConversationMappings(
      this.read<unknown>(this.feishuConversationMappingsFilePath, []),
    );
  }

  saveFeishuConversationMappings(
    mappings: FeishuConversationMapping[],
  ): void {
    writeSecureJsonFile(
      this.feishuConversationMappingsFilePath,
      normalizeFeishuConversationMappings(mappings),
    );
  }

  loadFeishuInbox(): FeishuInboxSnapshot {
    return normalizeFeishuInboxSnapshot(
      this.read<unknown>(this.feishuInboxFilePath, {}),
    );
  }

  saveFeishuInbox(snapshot: FeishuInboxSnapshot): void {
    writeSecureJsonFile(
      this.feishuInboxFilePath,
      normalizeFeishuInboxSnapshot(snapshot),
    );
  }

  loadOrCreateFeishuApprovalSecret(): Buffer {
    const stored = this.read<unknown>(this.feishuApprovalSecretFilePath, {});
    if (
      typeof stored === "object"
      && stored !== null
      && !Array.isArray(stored)
      && (stored as Record<string, unknown>).version === 1
      && typeof (stored as Record<string, unknown>).secret === "string"
    ) {
      const secret = Buffer.from(
        (stored as Record<string, string>).secret,
        "base64",
      );
      if (secret.length === 32) return secret;
    }
    const secret = randomBytes(32);
    writeSecureJsonFile(this.feishuApprovalSecretFilePath, {
      version: 1,
      secret: secret.toString("base64"),
    });
    return secret;
  }

  loadCodexImportSyncCursors(): CodexImportSyncCursorSnapshot | undefined {
    return this.read<CodexImportSyncCursorSnapshot | undefined>(
      this.codexImportSyncCursorFilePath,
      undefined,
    );
  }

  saveCodexImportSyncCursors(snapshot: CodexImportSyncCursorSnapshot): void {
    this.batch.put(this.codexImportSyncCursorFilePath, snapshot);
  }

  loadInputRequests(): InputRequest[] {
    return this.loadDirectoryJsonFiles<InputRequest>(
      this.inputRequestsDirectoryPath,
    );
  }

  saveInputRequestsBySession(
    sessionId: string,
    requests: InputRequest[],
  ): void {
    const filePath = path.join(
      this.inputRequestsDirectoryPath,
      `${safeFileName(sessionId)}.json`,
    );
    this.batch.put(filePath, requests);
  }

  deleteInputRequestsBySession(sessionId: string): void {
    const filePath = path.join(
      this.inputRequestsDirectoryPath,
      `${safeFileName(sessionId)}.json`,
    );
    this.batch.put(filePath, undefined);
  }

  private loadDirectoryJsonFiles<T>(directoryPath: string): T[] {
    try {
      const fileNames = [...new Set([...fs.readdirSync(directoryPath), ...this.batch.names(directoryPath)])]
        .filter((fileName) => fileName.endsWith(".json"));
      return fileNames.flatMap((fileName) => {
        const filePath = path.join(directoryPath, fileName);
        const payload = this.read<T[] | T>(filePath, []);
        return Array.isArray(payload) ? payload : [payload];
      });
    } catch {
      return [];
    }
  }
}

function mergeSessionHistoryEntries(
  legacyEntries: SessionTimelineEntry[],
  segmentedEntries: SessionTimelineEntry[],
): SessionTimelineEntry[] {
  return [...legacyEntries, ...segmentedEntries].sort((left, right) => {
    const leftTime = Date.parse(left.message.timestamp);
    const rightTime = Date.parse(right.message.timestamp);
    if (!Number.isFinite(leftTime) || !Number.isFinite(rightTime)) {
      return 0;
    }
    return leftTime - rightTime;
  });
}

export function createSessionTimelineEntry(
  message: ServerMessage,
): SessionTimelineEntry {
  return { message };
}

function parseTailSessionHistory(
  buffer: Buffer,
  sessionId: string,
  hasDroppedLeadingBytes: boolean,
): SessionTimelineEntry[] {
  const lines = buffer.toString("utf-8").split("\n");
  if (hasDroppedLeadingBytes) {
    // 尾部读取可能从 JSONL 行中间开始，首行必须丢弃，避免解析半截 JSON。
    lines.shift();
  }
  return parseSessionHistoryLines(lines, sessionId);
}

function parseSessionHistoryLines(
  lines: string[],
  sessionId: string,
): SessionTimelineEntry[] {
  const entries: SessionTimelineEntry[] = [];
  for (const line of lines) {
    const normalizedLine = line.trim();
    if (normalizedLine.length === 0) {
      continue;
    }

    try {
      const entry = JSON.parse(normalizedLine) as SessionTimelineEntry;
      if (entry && entry.message && entry.message.sessionId === sessionId) {
        entries.push(entry);
      }
    } catch {
      // 单行损坏时跳过该事件，避免历史文件局部损坏拖垮网关。
    }
  }
  return entries;
}

function filterEntriesBefore(
  entries: SessionTimelineEntry[],
  beforeMs: number,
): SessionTimelineEntry[] {
  return entries.filter((entry) => {
    const timestamp = Date.parse(entry.message.timestamp);
    return Number.isFinite(timestamp) && timestamp < beforeMs;
  });
}

function filterEntriesAfter(
  entries: SessionTimelineEntry[],
  afterMs: number,
  includeBoundary = false,
): SessionTimelineEntry[] {
  return entries.filter((entry) => {
    const timestamp = Date.parse(entry.message.timestamp);
    if (!Number.isFinite(timestamp)) {
      return false;
    }
    return includeBoundary ? timestamp >= afterMs : timestamp > afterMs;
  });
}

function hasReachedTimelineCursor(
  entries: SessionTimelineEntry[],
  cursorMs: number,
  includeBoundary = false,
): boolean {
  return entries.some((entry) => {
    const timestamp = Date.parse(entry.message.timestamp);
    if (!Number.isFinite(timestamp)) {
      return false;
    }
    return includeBoundary ? timestamp < cursorMs : timestamp <= cursorMs;
  });
}

function hasEnoughRecentConversationRounds(
  entries: SessionTimelineEntry[],
  maxRounds: number,
): boolean {
  if (entries.length === 0) {
    return false;
  }

  let userInputCount = 0;
  for (const entry of entries) {
    if (entry.message.type === "session-user-input") {
      userInputCount += 1;
    }
  }

  return userInputCount >= maxRounds;
}

function shouldContinueRecentHistoryTailScan(
  entries: SessionTimelineEntry[],
  maxEntries: number,
  totalBytes: number,
): boolean {
  if (totalBytes < RECENT_HISTORY_MAX_BYTES) {
    return true;
  }
  if (entries.length < maxEntries) {
    return false;
  }
  // 常规尾读仍受 32 MiB 限制；只有最老入选时间戳组尚未读完整时，
  // 才按块继续到该组边界，避免时间戳游标永久跳过组内事件。
  return (
    trimSessionTimelineEntriesToRecentTimestampBoundary(entries, maxEntries)
      .length === entries.length
  );
}
