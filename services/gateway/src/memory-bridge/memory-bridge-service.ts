import { characterMasks, getCachedEntrySearchView } from "./local-search-view.js";
import { NativeSessionBuffer } from "./native-session-buffer.js";
import { OpenVikingModelConfigService } from "./openviking-model-config-service.js";
import { redactSecrets } from "./openviking-admin-client.js";
import { LocalToOvSync } from "./local-to-ov-sync.js";
import { createHash, randomUUID } from "node:crypto";
import fs from "node:fs/promises";
import path from "node:path";
import {
  hasCodeLocationIntent,
  isDecisionConfirmationQuery,
  isLowSignalMemoryText,
  isTrivialRecallQuery,
} from "../gateway-memory-capture-policy.js";
import { redactMemorySecrets } from "../gateway-memory-validation.js";
import type { TaskBotCuratorProviderAccess } from "../taskbot-memory-curator.js";
import type { LightweightLlmUsageRecord } from "../usage-ledger.js";
import type { TaskBotStore } from "../taskbot-store.js";
import {
  FallbackMarkdownProvider,
  formatCompactRepoMap,
} from "./fallback-markdown-provider.js";
import {
  distillConversationBatch,
  filterBatchDistillTurns,
  isAdminDecisionOrCorrectionText,
  isExplicitRuleCommandText,
  MemoryBatchBuffer,
  resolveDistillModelTarget,
  selectRelevantExistingSummaries,
  type BatchDistillTurn,
  type DistillAutoRouteSettings,
} from "./memory-batch-distiller.js";
import {
  allowedUriPrefixesForScope,
  buildBotGlobalRuleUri,
  buildBotProjectEntryUri,
  buildGroupEntryUri,
  buildMemoryTags,
  formatMemoryMarkdownWithFrontmatter,
  buildProjectEntryUri,
  buildUserPreferenceUri,
  inferScopeFromUri,
  isUriAllowedForScope,
  normalizeVikingUri,
  redactWithSecretCount,
  sanitizeSlug,
  type AssembleMemoryPromptResult,
  type ConfirmMemoryDeliveryInput,
  type ConfirmMemoryDeliveryResult,
  type MemoryBatchTurnInput,
  type MemoryBridge,
  type MemoryBridgeMode,
  type MemoryHit,
  type MemoryPromptAssembleOptions,
  type MemoryProposalInput,
  type MemoryProposalResult,
  type MemoryScope,
  type MemoryScopeContext,
  type OpenVikingComponentSnapshot,
  type OpenVikingConfig,
  type OpenVikingConfigSource,
  type OpenVikingConnectionTestResult,
  type PendingConstitutionProposal,
  type TestOpenVikingConnectionInput,
  type TurnDigestPayload,
  type UpdateOpenVikingConfigInput,
} from "./memory-bridge-types.js";
import { COLD_OBSOLETE_AGE_MS } from "./memory-auto-hygiene-types.js";
import { MemoryAutoGovernor } from "./memory-auto-governor.js";
import {
  getEntryLastAccessMs,
  MemoryPinnedAutoTuner,
} from "./memory-pinned-auto-tuner.js";
import {
  applyRemoteRecallNoiseDefense,
  MemoryObsoleteSweeper,
  OpenVikingTombstoneCache,
} from "./memory-obsolete-sweeper.js";
import { OpenVikingEntryState } from "./openviking-entry-state.js";
import { detectMemoryConflict } from "./memory-conflict-detector.js";
import {
  BACKLOG_AUTO_APPROVED_DECISION_NOTE,
  MemoryConstitutionApplier,
  requiresManualApprovalTargetType,
} from "./memory-constitution-applier.js";
import { assembleMemoryPromptContextStructured } from "./memory-context-assembler.js";
import {
  computeRecallSignalSignature,
  evaluateRuleApplicability,
} from "./memory-rule-applicability.js";
import { MemoryDreamConsolidator } from "./memory-dream-consolidator.js";
import { MemoryDreamStore } from "./memory-dream-store.js";
import {
  MemoryGovernanceStore,
  toFrontmatterMeta,
  TRASH_RETENTION_MS,
} from "./memory-governance-store.js";
import { MemoryUsageStatsStore } from "./memory-usage-stats-store.js";
import {
  MemoryInjectionLedgerStore,
  buildInjectionScopeKey,
} from "./memory-injection-ledger.js";
import {
  MemoryPolicyFlagsStore,
  type MemoryP1PolicyConfig,
  type MemoryP1PolicyFlagsFile,
} from "./memory-policy-flags.js";
import {
  MemoryGovernanceError,
  type ConstitutionProposal,
  type MemoryConflict,
  type MemoryEntryIndexRecord,
  type MemoryPromptItemCategory,
  type MemoryRecallTrace,
  type MemorySearchRoute,
  type MemoryTurnCapturedEvent,
  type MemoryUsageStats,
} from "./memory-governance-types.js";
import {
  classifyOpenVikingError,
  OpenVikingClient,
  type OpenVikingSearchHit,
} from "./openviking-client.js";
import { OpenVikingConnection, probeOpenViking } from "./openviking-connection.js";
import { ProjectRepoMapSync } from "./project-repo-map-sync.js";
import {
  clampOpenVikingTuning,
  SystemComponentsStore,
  SystemComponentValidationError,
  toPublicOpenVikingConfig,
  validateAndNormalizeOpenVikingBaseUrl,
} from "./system-components-store.js";

const SEARCH_CACHE_TTL_MS = 45_000;
const SEARCH_CACHE_MAX_ENTRIES = 200;
const DEFAULT_RECALL_SCORE_THRESHOLD = 0.45;
const COMPLEX_QUERY_RE = /为什么|架构|全局|对比|选型|跨模块|根因|演进/u;
const LOCAL_SHORT_CIRCUIT_MIN_SCORE = 0.72;
const LOCAL_SHORT_CIRCUIT_MAX_QUERY_CHARS = 160;
const RELATIVE_QUERY_PATH_RE = /[a-zA-Z0-9._-]+\/[a-zA-Z0-9._/-]+/g;

function isNoisyRecallUri(uri: string): boolean {
  // 远端历史 /repo-map/ 已被本地 L0 RepoMap 替代；legacy-memory.md 已随静态系统提示词注入，不重复占 L2 召回槽位。
  return uri.includes("/repo-map/") || /\/rules\/legacy-memory(?:\.md)?$/i.test(uri);
}

export { hasCodeLocationIntent, isTrivialRecallQuery };

function extractLocalQuerySignals(query: string, targetPaths?: readonly string[]): {
  queryLower: string;
  queryPaths: string[];
  queryTokens: string[];
} {
  const queryLower = query.normalize("NFKC").toLowerCase().trim();
  const pathSet = new Set<string>();
  for (const p of targetPaths ?? []) {
    const clean = p.trim().replace(/\\/g, "/").replace(/^\/+/, "").toLowerCase();
    if (clean) pathSet.add(clean);
  }
  for (const match of queryLower.matchAll(RELATIVE_QUERY_PATH_RE)) {
    const candidate = match[0].replace(/^\/+/, "");
    if (candidate && !candidate.includes("://") && candidate !== "l0/l1") {
      pathSet.add(candidate);
    }
  }

  const tokenSet = new Set<string>();
  for (const match of queryLower.matchAll(/[a-z0-9._-]{3,}/g)) {
    tokenSet.add(match[0]);
    if (tokenSet.size >= 24) break;
  }
  const cjkChunks = queryLower
    .replace(/[^\u4e00-\u9fff]+/g, " ")
    .trim()
    .split(/\s+/)
    .filter(Boolean);
  for (const chunk of cjkChunks) {
    if (tokenSet.size >= 24) break;
    if (chunk.length <= 2) {
      if (chunk.length >= 2) tokenSet.add(chunk);
      continue;
    }
    for (let i = 0; i <= chunk.length - 2 && tokenSet.size < 24; i += 1) {
      tokenSet.add(chunk.slice(i, i + 2));
    }
  }
  return {
    queryLower,
    queryPaths: [...pathSet],
    queryTokens: [...tokenSet],
  };
}

/** 本地兜底检索对长期未访问普通记忆的温和冷衰减系数（仅微降排序分，不丢弃）。 */
const LOCAL_COLD_MEMORY_SCORE_FACTOR = 0.85;

/** Stage 1 授权子集内本地内存轻量检索（< 5ms / 6,000 条）。 */
export function searchLocalScopedEntries(
  entries: readonly MemoryEntryIndexRecord[],
  query: string,
  opts?: {
    scope?: MemoryScope;
    limit?: number;
    excludeStale?: boolean;
    targetPaths?: readonly string[];
  },
): { hits: MemoryHit[]; exactPathHit: boolean } {
  const limit = Math.max(1, Math.min(20, opts?.limit ?? 5));
  const cleanQuery = query.trim();
  if (!cleanQuery && (!opts?.targetPaths || opts.targetPaths.length === 0)) {
    return { hits: [], exactPathHit: false };
  }

  const nowMs = Date.now();
  const { queryLower, queryPaths, queryTokens } = extractLocalQuerySignals(cleanQuery, opts?.targetPaths);
  const checkPaths = queryPaths.length > 0 || queryLower.includes("/");
  // 子串命中的首字符必在原查询中，目录前缀命中的首字符必与规范化路径相同。
  const queryMask = characterMasks(queryLower);
  let pathMask = checkPaths ? queryMask.lowerMask | queryMask.upperMask : 0;
  for (const qp of queryPaths) pathMask |= 1 << (qp.charCodeAt(0) & 31);
  const tokenMasks = queryTokens.map(t => characterMasks(t));
  const lower = tokenMasks.map(m => m.lowerMask);
  const upper = tokenMasks.map(m => m.upperMask);
  const tokenCount = queryTokens.length;
  const scored: Array<{ hit: MemoryHit; exactPathHit: boolean; updatedAt: string }> = [];
  let anyExactPathHit = false;

  for (let idx = 0; idx < entries.length; idx += 1) {
    const entry = entries[idx]!;
    if (entry.status === "forgotten" || entry.status === "superseded") continue;
    if (opts?.excludeStale && entry.status === "stale") continue;
    if (opts?.scope && entry.scope !== opts.scope) continue;

    const view = getCachedEntrySearchView(entry);
    let exactPathHit = false;
    if ((pathMask & view.pathInitials) !== 0) {
      for (let pi = 0; pi < view.relatedPaths.length; pi += 1) {
        const cleanPath = view.relatedPaths[pi]!;
        if (queryLower.includes(cleanPath)) {
          exactPathHit = true;
          break;
        }
        for (let qi = 0; qi < queryPaths.length; qi += 1) {
          const qp = queryPaths[qi]!;
          // 先检查目录边界，避免每个候选路径都创建带斜杠的临时字符串。
          if (qp === cleanPath ||
              (qp[cleanPath.length] === "/" && qp.startsWith(cleanPath)) ||
              (cleanPath[qp.length] === "/" && cleanPath.startsWith(qp))) {
            exactPathHit = true;
            break;
          }
        }
        if (exactPathHit) break;
      }
    }

    let tokenScore = 0;
    if (tokenCount > 0) {
      let matched = 0;
      for (let i = 0; i < tokenCount; i += 1) {
        if ((view.lowerMask & lower[i]!) !== lower[i]! ||
            (view.upperMask & upper[i]!) !== upper[i]!) continue;
        const tok = queryTokens[i]!;
        if (view.title.includes(tok) || view.abstract.includes(tok)) {
          matched += 1;
        }
      }
      if (matched > 0) {
        tokenScore = (matched / tokenCount) * 0.45;
      }
    }

    if (!exactPathHit && tokenScore <= 0) {
      continue;
    }

    if (isNoisyRecallUri(entry.uri)) continue;
    const kindBoost =
      entry.kind === "decision" || entry.kind === "pitfall" || entry.kind === "rule" ? 0.08 : 0;
    let score = Math.min(1, (exactPathHit ? 0.55 : 0) + tokenScore + kindBoost);
    if (entry.status === "stale") {
      score *= 0.65;
    } else if (
      entry.status === "active"
      && !entry.pinned
      && entry.tier !== "L3_CONSTITUTION"
      && !exactPathHit
    ) {
      const createdMs = Date.parse(entry.createdAt);
      const updatedMs = Date.parse(entry.updatedAt);
      const latestActivityMs = Math.max(
        Number.isFinite(createdMs) ? createdMs : 0,
        Number.isFinite(updatedMs) ? updatedMs : 0,
        getEntryLastAccessMs(entry),
      );
      if (latestActivityMs > 0 && nowMs - latestActivityMs >= COLD_OBSOLETE_AGE_MS) {
        // 普通长期未访问记忆仅温和降权，保持 100% 可召回；命中刷新 lastHitAt 后自然回温。
        score *= LOCAL_COLD_MEMORY_SCORE_FACTOR;
      }
    }
    if (exactPathHit) {
      anyExactPathHit = true;
    }

    scored.push({
      exactPathHit,
      updatedAt: entry.updatedAt,
      hit: {
        id: entry.id,
        uri: entry.uri,
        version: entry.version,
        title: entry.title,
        scope: entry.scope,
        tier: entry.tier,
        kind: entry.kind,
        status: entry.status === "stale" ? "stale" : "active",
        pinned: entry.pinned,
        ...(entry.applicability ? { applicability: entry.applicability } : {}),
        score,
        abstract: entry.abstract,
        ...(entry.overview ? { overview: entry.overview } : {}),
        ...(entry.relatedPaths.length > 0 ? { relatedPaths: entry.relatedPaths } : {}),
        ...(entry.sourceCommit ? { sourceCommit: entry.sourceCommit } : {}),
        ...(entry.staleReason ? { staleReason: entry.staleReason } : {}),
      },
    });
  }

  scored.sort((a, b) => b.hit.score - a.hit.score || b.updatedAt.localeCompare(a.updatedAt));
  return {
    hits: scored.slice(0, limit).map((item) => item.hit),
    exactPathHit: anyExactPathHit,
  };
}

export type MemoryTurnCaptureMode = "legacy_turn" | "batch_distill";

export interface MemoryBridgeServiceOptions {
  dataDir: string;
  openViking: OpenVikingConfig;
  taskBotStore?: Pick<
    TaskBotStore,
    "botDir" | "getBot" | "readCoreFiles" | "writeCoreFiles" | "readKnowledgeFile" | "writeKnowledgeFile"
  >;
  providers?: TaskBotCuratorProviderAccess;
  getDistillSettings?: () => Promise<DistillAutoRouteSettings | undefined>;
  turnCaptureMode?: MemoryTurnCaptureMode;
  batchQuietMs?: number;
  batchMaxTurns?: number;
  distillTimeoutMs?: number;
  fetchImpl?: typeof fetch;
  repoMapDebounceMs?: number;
  recallScoreThreshold?: number;
  autoGovernOnStartup?: boolean;
  p1Policy?: MemoryP1PolicyFlagsFile;
  onDistillUsage?: (record: LightweightLlmUsageRecord) => void;
  onLog?: (message: string) => void;
}

export { redactWithSecretCount };

function cleanHitUri(rawUri: string): string {
  const normalized = normalizeVikingUri(rawUri);
  if (normalized.endsWith("/.abstract.md")) {
    return normalized.slice(0, -"/.abstract.md".length);
  }
  if (normalized.endsWith("/.overview.md")) {
    return normalized.slice(0, -"/.overview.md".length);
  }
  return normalized;
}

function parseTagMap(tags?: string[]): Record<string, string> {
  const map: Record<string, string> = {};
  for (const tag of tags ?? []) {
    const eq = tag.indexOf("=");
    if (eq > 0) {
      map[tag.slice(0, eq)] = tag.slice(eq + 1);
    }
  }
  return map;
}

function mapOpenVikingHit(hit: OpenVikingSearchHit): MemoryHit | undefined {
  if (!hit.uri) return undefined;
  let uri: string;
  try {
    uri = cleanHitUri(hit.uri);
  } catch {
    return undefined;
  }
  const tagMap = parseTagMap(hit.tags);
  const rawStatus = tagMap.status;
  // 回收站（forgotten）或已被冲突裁决替代（superseded）的记忆严禁从远端索引复活
  if (rawStatus === "forgotten" || rawStatus === "superseded") {
    return undefined;
  }
  const status = rawStatus === "stale" || rawStatus === "pending_approval"
    ? rawStatus
    : "active";
  const scope = (
    tagMap.scope === "project"
    || tagMap.scope === "group"
    || tagMap.scope === "bot_project"
    || tagMap.scope === "bot_global"
    || tagMap.scope === "user"
  )
    ? tagMap.scope
    : inferScopeFromUri(uri);
  const tier = (
    tagMap.tier === "L1_CACHE"
    || tagMap.tier === "L2_EXPERIENCE"
    || tagMap.tier === "L3_CONSTITUTION"
  )
    ? tagMap.tier
    : "L2_EXPERIENCE";

  const relatedPaths = (hit.tags ?? [])
    .filter((t) => t.startsWith("path="))
    .map((t) => t.slice(5))
    .filter(Boolean);
  const rawTitle = uri.split("/").filter(Boolean).pop() ?? uri;
  const baseScore = typeof hit.score === "number" ? hit.score : 0.5;
  const adjustedScore = status === "stale" ? baseScore * 0.65 : baseScore;

  return {
    uri,
    title: rawTitle.replace(/\.md$/i, ""),
    scope,
    tier,
    status,
    score: adjustedScore,
    abstract: (hit.abstract ?? hit.content ?? "").trim(),
    ...(hit.overview ? { overview: hit.overview.trim() } : {}),
    ...(relatedPaths.length > 0 ? { relatedPaths } : {}),
    ...(tagMap.commit ? { sourceCommit: tagMap.commit } : {}),
    ...(status === "stale" && tagMap.commit
      ? { staleReason: `关联文件已于提交 ${tagMap.commit} 变更` }
      : {}),
  };
}

/**
 * MemoryBridge 门面服务：
 * - 统一协调 OpenVikingClient、FallbackMarkdownProvider 与 ProjectRepoMapSync；
 * - 强制域名隔离、Secret 脱敏、L3 宪法提案拦截及熔断无感降级。
 */
export class MemoryBridgeService implements MemoryBridge {
  readonly dataDir: string;
  readonly client: OpenVikingClient;
  readonly fallback: FallbackMarkdownProvider;
  readonly governanceStore: MemoryGovernanceStore;
  readonly constitutionApplier: MemoryConstitutionApplier;
  readonly localToOv: LocalToOvSync;
  private readonly resetWorkers: () => void;
  autoGovernor!: MemoryAutoGovernor;
  readonly dreamStore: MemoryDreamStore;
  dreamConsolidator!: MemoryDreamConsolidator;
  tombstoneCache!: OpenVikingTombstoneCache;
  pinnedAutoTuner!: MemoryPinnedAutoTuner;
  autoHygiene!: MemoryObsoleteSweeper;
  readonly repoMapSync: ProjectRepoMapSync;
  private rootApiKey?: string;
  private readonly ovModels: OpenVikingModelConfigService;
  readonly componentsStore: SystemComponentsStore;
  readonly turnCaptureMode: MemoryTurnCaptureMode;
  private readonly providers?: TaskBotCuratorProviderAccess;
  private readonly getDistillSettings?: () => Promise<DistillAutoRouteSettings | undefined>;
  private readonly distillTimeoutMs?: number;
  private batchBuffer!: MemoryBatchBuffer;
  private readonly fetchImpl?: typeof fetch;
  private readonly recallScoreThreshold: number;
  private readonly autoGovernOnStartup: boolean;
  private readonly onDistillUsage?: (record: LightweightLlmUsageRecord) => void;
  private readonly onLog?: (message: string) => void;
  private readonly searchCache = new Map<string, { expiresAtMs: number; hits: MemoryHit[] }>();
  private readonly inFlightSearches = new Map<string, Promise<{ hits: MemoryHit[]; searchRoute: MemorySearchRoute }>>();
  private readonly usageStatsStore: MemoryUsageStatsStore;
  readonly policyFlagsStore: MemoryPolicyFlagsStore;
  readonly injectionLedger: MemoryInjectionLedgerStore;
  private readonly connection: OpenVikingConnection;
  private configSource: OpenVikingConfigSource;
  private configUpdatedAt: string | null = null;
  private authRevision = 1;

  constructor(options: MemoryBridgeServiceOptions) {
    this.dataDir = options.dataDir;
    this.onDistillUsage = options.onDistillUsage;
    this.onLog = options.onLog;
    this.fetchImpl = options.fetchImpl;
    this.recallScoreThreshold =
      typeof options.recallScoreThreshold === "number" && Number.isFinite(options.recallScoreThreshold)
        ? Math.max(0, Math.min(1, options.recallScoreThreshold))
        : DEFAULT_RECALL_SCORE_THRESHOLD;
    this.providers = options.providers;
    this.getDistillSettings = options.getDistillSettings;
    this.distillTimeoutMs = options.distillTimeoutMs;
    this.autoGovernOnStartup = options.autoGovernOnStartup !== false;
    this.turnCaptureMode =
      options.turnCaptureMode
      ?? (process.env.RCODEX_MEMORY_CAPTURE_MODE === "legacy_turn" ? "legacy_turn" : "batch_distill");
    this.fallback = new FallbackMarkdownProvider(options.dataDir);
    this.governanceStore = new MemoryGovernanceStore(options.dataDir);
    this.usageStatsStore = new MemoryUsageStatsStore(options.dataDir);
    this.policyFlagsStore = new MemoryPolicyFlagsStore(options.dataDir, options.p1Policy);
    this.injectionLedger = new MemoryInjectionLedgerStore();
    this.componentsStore = new SystemComponentsStore(options.dataDir, options.openViking);
    this.configSource = options.openViking.enabled || Boolean(options.openViking.baseUrl?.trim())
      ? "env"
      : "default";
    const { rootApiKey, ...daily } = options.openViking;
    this.rootApiKey = rootApiKey?.trim() || undefined;
    this.ovModels = new OpenVikingModelConfigService(() => ({
      config: { ...this.client.getConfig(), rootApiKey: this.rootApiKey },
      source: this.configSource, version: this.client.getRuntimeState().version,
    }), this.providers, this.fetchImpl);
    this.client = new OpenVikingClient({
      config: daily,
      fetchImpl: options.fetchImpl,
      onHealthChange: () => this.connection.onHealthChange(),
      onCircuitTrip: (reason) => {
        this.onLog?.(`[memory-bridge] OpenViking 连续异常已触发熔断降级: ${redactSecrets(reason, [this.client.getConfig().apiKey, this.rootApiKey])}`);
      },
      onWriteCall: () => {
        this.usageStatsStore.record({ writeCalls: 1 });
      },
    });
    this.localToOv = new LocalToOvSync(this);
    // 旧版离线写入也会标 syncPending，探活补偿只允许处理有效置顶，普通条目必须显式投放。
    const pendingPins: MemoryGovernanceStore = Object.create(this.governanceStore);
    pendingPins.listEntries = async () => (await this.governanceStore.listEntries())
      .filter(entry => entry.pinned && entry.status === "active");
    pendingPins.writeEntry = (...args) => this.governanceStore.writeEntry(...args);
    this.connection = new OpenVikingConnection(
      this.client, pendingPins, () => this.invalidateSearchCache(), this.fetchImpl,
    );
    this.constitutionApplier = new MemoryConstitutionApplier({
      store: this.governanceStore,
      client: this.client,
      taskBotStore: options.taskBotStore,
      dataDir: options.dataDir,
      onLog: options.onLog,
    });
    this.dreamStore = new MemoryDreamStore(options.dataDir);
    this.resetWorkers = () => {
      this.autoGovernor = new MemoryAutoGovernor({
        governanceStore: this.governanceStore,
        client: this.client,
        providers: options.providers,
        getDistillSettings: options.getDistillSettings,
        fetchImpl: options.fetchImpl,
        llmTimeoutMs: options.distillTimeoutMs,
        onLlmUsage: options.onDistillUsage,
        onLog: options.onLog,
        invalidateSearchCache: () => this.invalidateSearchCache(),
        resolveProjectRepoRoot: async (projectId) => {
          const ov = await this.repoMapSync.getProjectOverview(projectId).catch(() => undefined);
          return ov
            ? { canonicalRepoRoot: ov.canonicalRepoRoot, headCommit: ov.currentHeadCommit || ov.lastSyncedCommit }
            : {};
        },
        writeNewEntry: async (entryCtx, entryInput) => {
          const written = await this.proposeInternal(entryCtx, entryInput, {
            explicitScope: entryInput.scope,
            forceCreate: true,
            skipFingerprint: true,
            pinned: entryInput.pinned,
          });
          if (!written.entry) {
            throw new Error("auto_governor_write_entry_failed");
          }
          return written.entry;
        },
      });
      this.dreamConsolidator = new MemoryDreamConsolidator({
        dreamStore: this.dreamStore,
        governanceStore: this.governanceStore,
        client: this.client,
        providers: options.providers,
        getDistillSettings: options.getDistillSettings,
        fetchImpl: options.fetchImpl,
        onLlmUsage: options.onDistillUsage,
        onLog: options.onLog,
        canAccessRemoteUri: (uri) => this.canAccessRemoteUri(uri),
        invalidateSearchCache: () => this.invalidateSearchCache(),
        onRunCompleted: async () => {
          await this.autoHygiene.runAutoHygiene({ trigger: "dream", skipPinnedTune: true });
        },
        writeCrystalEntry: async (entryCtx, entryInput) => {
          const written = await this.proposeInternal(entryCtx, entryInput, {
            explicitScope: entryInput.scope,
            forceCreate: true,
            skipFingerprint: true,
            pinned: false,
          });
          if (!written.entry) {
            throw new Error("dream_crystal_write_failed");
          }
          return written.entry;
        },
      });
      this.batchBuffer = new MemoryBatchBuffer({
        quietMs: options.batchQuietMs,
        maxTurns: options.batchMaxTurns,
        onFlush: (bucket) => this.distillAndStoreBucket(bucket),
        onLog: options.onLog,
      });
      const entryState = new OpenVikingEntryState(this);
      this.tombstoneCache = new OpenVikingTombstoneCache(entryState);
      this.pinnedAutoTuner = new MemoryPinnedAutoTuner({
        governanceStore: this.governanceStore,
        client: this.client,
        getEngineMode: () => this.getActiveEngineMode(),
        remoteReady: () => this.remoteReady(),
        canAccessRemoteUri: (uri) => this.canAccessRemoteUri(uri),
        entryState,
        providers: options.providers,
        getDistillSettings: options.getDistillSettings,
        fetchImpl: options.fetchImpl,
        onLlmUsage: options.onDistillUsage,
        invalidateSearchCache: () => this.invalidateSearchCache(),
        onLog: options.onLog,
      });
      this.autoHygiene = new MemoryObsoleteSweeper({
        governanceStore: this.governanceStore,
        client: this.client,
        tombstoneCache: this.tombstoneCache,
        pinnedTuner: this.pinnedAutoTuner,
        getEngineMode: () => this.getActiveEngineMode(),
        remoteReady: () => this.remoteReady(),
        canAccessRemoteUri: (uri) => this.canAccessRemoteUri(uri),
        listRemoteRootUris: async () => {
          const roots = [
            "viking://resources/projects",
            "viking://resources/groups",
            "viking://agent/bots",
          ];
          if (this.userNamespace) {
            roots.push(`viking://user/${this.userNamespace}`);
          }
          return roots;
        },
        resolveProjectRepoRoot: async (projectId) => {
          const ov = await this.repoMapSync.getProjectOverview(projectId).catch(() => undefined);
          return ov?.canonicalRepoRoot;
        },
        invalidateSearchCache: () => this.invalidateSearchCache(),
        onLog: options.onLog,
      });
    };
    this.resetWorkers();
    this.repoMapSync = new ProjectRepoMapSync({
      fallback: this.fallback,
      governanceStore: this.governanceStore,
      client: this.client,
      debounceMs: options.repoMapDebounceMs,
      onLog: options.onLog,
      onSkippedRemotePush: () => {
        this.usageStatsStore.record({ repoMapSkippedRemote: 1 });
      },
      onStaleEntriesMarked: ({ projectId, canonicalRepoRoot, commitSha, staleUris }) => {
        if (this.native) return;
        void this.autoGovernor
          .verifyStaleEntries({
            projectId,
            canonicalRepoRoot,
            headCommit: commitSha,
            uris: staleUris,
            maxLlm: 8,
          })
          .catch(() => undefined);
      },
    });
  }

  /** 启动时加载 UI 持久化的系统组件配置、用量统计与共治索引。 */
  async initialize(): Promise<void> {
    await Promise.all([
      this.governanceStore.ensureLoaded(),
      this.usageStatsStore.load(),
      this.dreamStore.ensureLoaded(),
    ]);
    const resolved = await this.componentsStore.resolveOpenVikingState();
    this.configSource = resolved.source;
    this.configUpdatedAt = resolved.updatedAt;
    if (resolved.source === "ui") {
      this.applyOpenVikingConnection(resolved.config);
    }
    if (!this.native) await this.autoApproveBacklogProposals();
    this.applyEngine();
    void this.connection.start();
  }

  private get native() { return this.client.getConfig().enabled; }

  getActiveEngineMode() { return this.native ? "openviking_native" as const : "local_managed" as const; }

  remoteReady() { return this.client.isAvailable() && !this.client.isDegraded(); }

  canProjectToOv(uri: string) {
    return this.connection.canAccessRemoteUri(uri);
  }

  private applyEngine(rebuild = false) {
    if (this.native || rebuild) {
      this.autoGovernor.dispose();
      this.dreamConsolidator.dispose();
      this.batchBuffer.dispose();
      this.autoHygiene.dispose();
    }
    if (rebuild) this.resetWorkers();
    if (this.native) {
      if (this.autoGovernOnStartup) {
        this.autoHygiene.startScheduler();
      }
      return;
    }
    if (this.autoGovernOnStartup) {
      // 启动异步限流消化存量 open 冲突与 stale 待核验条目，绝不阻塞 Gateway 端口就绪。
      this.autoGovernor.scheduleStartupDigest(500);
      this.dreamConsolidator.startScheduler();
      this.autoHygiene.startScheduler();
    }
  }

  /** 清理指定 URI 的本地 OV 墓碑并失效缓存（供回收站恢复闭环调用）。 */
  async clearRemoteTombstone(uri: string): Promise<void> {
    await this.tombstoneCache.clearHidden(uri);
    this.invalidateSearchCache();
  }

  /** 启动加载时幂等消化历史积压的非 bot_soul/bot_skill 待审提案，清空历史存量积压。 */
  async autoApproveBacklogProposals(): Promise<{ approved: number; skipped: number }> {
    await this.governanceStore.ensureLoaded();
    const all = await this.governanceStore.listProposals();
    const backlog = all
      .filter(
        (p) =>
          p.status === "pending_approval" && !requiresManualApprovalTargetType(p.targetType),
      )
      .sort((a, b) => a.createdAt.localeCompare(b.createdAt));

    if (backlog.length === 0) {
      return { approved: 0, skipped: 0 };
    }

    let approved = 0;
    let skipped = 0;
    for (const proposal of backlog) {
      const fpScope: MemoryScope =
        proposal.targetType === "bot_global_promotion"
          ? "bot_global"
          : proposal.scopeContext.projectId
            ? "project"
            : proposal.scopeContext.botId
              ? "bot_project"
              : "user";
      const matched = this.governanceStore.fingerprintMatcher.match({
        scope: fpScope,
        projectId: proposal.scopeContext.projectId,
        groupId: proposal.scopeContext.groupId,
        botId: proposal.scopeContext.botId,
        title: proposal.title,
        content: proposal.diff.afterText,
      });
      if (matched) {
        await this.constitutionApplier
          .decideProposal(proposal.id, {
            decision: "reject",
            blockSimilar: false,
            rejectReason: `启动自动消化积压：命中防复燃指纹 (${matched.id})，已自动拦截`,
          })
          .catch(() => undefined);
        skipped += 1;
        continue;
      }

      try {
        await this.constitutionApplier.decideProposal(proposal.id, {
          decision: "approve",
          expectedBeforeHash: proposal.diff.beforeHash,
          decisionNote: BACKLOG_AUTO_APPROVED_DECISION_NOTE,
        });
        approved += 1;
      } catch (error) {
        const reason = error instanceof Error ? error.message : String(error);
        // 历史积压若因目标漂移/越权/内容过短无法直通，则跳过而不写入负反馈指纹，避免队列卡死。
        await this.constitutionApplier
          .decideProposal(proposal.id, {
            decision: "reject",
            blockSimilar: false,
            rejectReason: `启动自动消化积压已跳过：${reason.slice(0, 140)}`,
          })
          .catch(() => undefined);
        skipped += 1;
      }
    }

    if (approved > 0) {
      this.invalidateSearchCache();
    }
    this.onLog?.(
      `[memory-bridge] 启动自动消化历史积压提案完成：生效 ${approved} 条，拦截/跳过 ${skipped} 条`,
    );
    return { approved, skipped };
  }

  private buildComponentSnapshot(): OpenVikingComponentSnapshot {
    const currentConfig = this.client.getConfig();
    const runtimeState = this.client.getRuntimeState();
    let status: "healthy" | "degraded" | "disabled";
    if (!runtimeState.configured) {
      status = currentConfig.enabled ? "degraded" : "disabled";
    } else if (this.client.isDegraded()) {
      status = "degraded";
    } else {
      status = "healthy";
    }

    const baseUrl = currentConfig.baseUrl?.trim().replace(/\/+$/, "") || "";
    const studioUrl = status === "healthy" && baseUrl ? `${baseUrl}/studio/` : null;

    return {
      config: toPublicOpenVikingConfig({
        config: { ...currentConfig, rootApiKey: this.rootApiKey },
        source: this.configSource,
        updatedAt: this.configUpdatedAt,
      }),
      runtime: {
        status,
        circuitState: runtimeState.circuitState,
        consecutiveFailures: runtimeState.consecutiveFailures,
        circuitOpenUntil: runtimeState.circuitOpenUntil,
        version: runtimeState.version ? redactSecrets(runtimeState.version, [currentConfig.apiKey, this.rootApiKey]) : null,
        lastError: runtimeState.lastError ? redactSecrets(runtimeState.lastError, [currentConfig.apiKey, this.rootApiKey]) : null,
        lastCheckedAt: runtimeState.lastCheckedAt,
        studioUrl,
      },
    };
  }

  get userNamespace(): string | undefined {
    return this.connection.userNamespace;
  }

  get userWriteNamespace(): string {
    return this.userNamespace ?? (this.client.isConfigured() ? "default" : "admin");
  }

  canAccessRemoteUri(uri: string): boolean {
    return this.remoteReady() && this.connection.canAccessRemoteUri(uri);
  }

  async getOpenVikingSnapshot(opts?: { probe?: boolean }): Promise<OpenVikingComponentSnapshot> {
    if (opts?.probe && this.client.isConfigured()) {
      await this.connection.probe();
    }
    return this.buildComponentSnapshot();
  }

  private applyOpenVikingConnection({ rootApiKey, ...daily }: OpenVikingConfig) {
    this.rootApiKey = rootApiKey;
    this.client.updateConfig(daily);
  }

  getOpenVikingModelConfig() { return this.ovModels.get(); }
  updateOpenVikingModelConfig(body: unknown) { return this.ovModels.update(body); }
  restartOpenViking(body: unknown) { return this.ovModels.restart(body); }

  /** 保存 OpenViking 系统组件配置并立即运行时热更新与重置熔断器。 */
  async updateOpenVikingConfig(
    input: UpdateOpenVikingConfigInput,
  ): Promise<OpenVikingComponentSnapshot> {
    return this.ovModels.exclusive(() => this.saveOpenVikingConnection(input));
  }

  private async saveOpenVikingConnection(input: UpdateOpenVikingConfigInput) {
    const resolved = await this.componentsStore.saveOpenVikingConfig(input);
    this.configSource = resolved.source;
    this.configUpdatedAt = resolved.updatedAt;
    this.localToOv.resetTarget();
    this.nativeBuffer.clear();
    this.ovSessionSync = { syncedSessions: 0 };
    this.applyOpenVikingConnection(resolved.config);
    this.applyEngine(true);
    this.notifyAuthScopeChanged();
    await this.connection.start();
    return this.buildComponentSnapshot();
  }

  /** 测试当前表单或已保存 OpenViking 配置的连通性与鉴权，不影响运行中熔断器状态。 */
  async testOpenVikingConnection(
    input?: TestOpenVikingConnectionInput,
  ): Promise<OpenVikingConnectionTestResult> {
    const active = this.client.getConfig();
    const revision = this.connection.revision;
    let baseUrl: string | undefined;
    try {
      baseUrl = input?.baseUrl !== undefined
        ? validateAndNormalizeOpenVikingBaseUrl(input.baseUrl)
        : active.baseUrl;
    } catch (error) {
      return {
        ok: false,
        healthy: false,
        latencyMs: 0,
        code: "invalid_url",
        message: error instanceof SystemComponentValidationError
          ? error.message
          : "服务地址格式不正确。",
      };
    }

    if (!baseUrl) {
      return {
        ok: false,
        healthy: false,
        latencyMs: 0,
        code: "invalid_url",
        message: "请先填写 OpenViking 服务地址。",
      };
    }

    let apiKey: string | undefined;
    if (input?.clearApiKey === true || input?.apiKey === null || input?.apiKey === "") {
      apiKey = undefined;
    } else if (typeof input?.apiKey === "string") {
      apiKey = input.apiKey.trim() || undefined;
    } else {
      apiKey = active.baseUrl === baseUrl ? active.apiKey : undefined;
    }

    const tuning = clampOpenVikingTuning({
      requestTimeoutMs: input?.requestTimeoutMs ?? active.requestTimeoutMs,
      circuitFailureThreshold: active.circuitFailureThreshold,
      circuitCooldownMs: active.circuitCooldownMs,
    });

    const tempClient = new OpenVikingClient({
      config: {
        enabled: true,
        baseUrl,
        ...(apiKey ? { apiKey } : {}),
        ...tuning,
      },
      fetchImpl: this.fetchImpl,
    });

    const started = Date.now();
    try {
      const health = await probeOpenViking(tempClient, tuning.requestTimeoutMs);
      if (health.version) health.version = redactSecrets(health.version, [apiKey, active.apiKey, this.rootApiKey]);
      if (!health.healthy) {
        return {
          ok: false,
          healthy: false,
          latencyMs: Date.now() - started,
          ...(health.version ? { version: health.version } : {}),
          code: "incompatible",
          message: "服务返回非健康状态或版本不兼容。",
        };
      }
      const latencyMs = Date.now() - started;

      // 若测试目标与当前已启用配置一致，顺带刷新运行态快照并恢复熔断。
      if (
        active.enabled
        && active.baseUrl === baseUrl
        && (active.apiKey ?? undefined) === apiKey
      ) {
        this.connection.acceptProbe(health, revision);
        this.notifyAuthScopeChanged();
      }

      return {
        ok: true,
        healthy: true,
        latencyMs,
        ...(health.version ? { version: health.version } : {}),
        message: health.version
          ? `连接成功（OpenViking v${health.version}，耗时 ${latencyMs}ms）`
          : `连接成功（耗时 ${latencyMs}ms）`,
      };
    } catch (error) {
      const classified = classifyOpenVikingError(error);
      return {
        ok: false,
        healthy: false,
        latencyMs: Date.now() - started,
        code: classified.code,
        message: redactSecrets(classified.message, [apiKey, active.apiKey, this.rootApiKey]),
      };
    }
  }

  mode(): MemoryBridgeMode {
    return this.remoteReady() ? "openviking" : "fallback";
  }

  dispose(): void {
    this.nativeBuffer.clear();
    this.localToOv.cancel();
    this.connection.dispose();
    this.batchBuffer.dispose();
    this.repoMapSync.dispose();
    this.autoGovernor.dispose();
    this.dreamConsolidator.dispose();
    this.autoHygiene.dispose();
    this.governanceStore.dispose();
    this.usageStatsStore.dispose();
    this.injectionLedger.clear();
    this.searchCache.clear();
    this.inFlightSearches.clear();
  }

  /** 清空 45s 检索短窗缓存（写入/变更记忆或切换配置时调用以防脏读）。 */
  invalidateSearchCache(): void {
    this.searchCache.clear();
    this.inFlightSearches.clear();
  }

  getAuthRevision(): string {
    return `${this.authRevision}:${this.connection.revision}`;
  }

  /** 当授权范围、项目绑定或连接配置变更时递增 authRevision 并立即淘汰旧缓存。 */
  notifyAuthScopeChanged(): void {
    this.authRevision += 1;
    this.invalidateSearchCache();
  }

  notifyContextEpochChanged(
    ctx: MemoryScopeContext,
    sessionId: string | undefined,
    contextEpoch: number,
  ): void {
    const scopeKey = buildInjectionScopeKey(ctx, this.userNamespace);
    this.injectionLedger.advanceEpochWatermark(scopeKey, sessionId, contextEpoch);
    this.invalidateSearchCache();
  }

  /** 一键回滚或异常处置时清理 P1 内存态（账本、搜索缓存、在途去重）并推进 authRevision。 */
  resetP1RuntimeState(projectId?: string): void {
    this.injectionLedger.clear(projectId);
    this.notifyAuthScopeChanged();
  }

  async getP1Policy(projectId?: string): Promise<MemoryP1PolicyConfig> {
    return await this.policyFlagsStore.resolvePolicy(projectId);
  }

  async updateP1Policy(input: {
    projectId?: string;
    patch: Partial<MemoryP1PolicyConfig>;
    persist?: boolean;
  }): Promise<MemoryP1PolicyConfig> {
    const next = await this.policyFlagsStore.setPolicy(input);
    this.resetP1RuntimeState(input.projectId);
    return next;
  }

  /** 列出当前网关已知的规范项目（供单聊线程绑定校验与下拉展示）。 */
  async listAuthorizedProjects(): Promise<
    Array<{
      projectId: string;
      name: string;
      canonicalRepoRoot: string;
      activeCount: number;
    }>
  > {
    await this.governanceStore.ensureLoaded();
    const repoMapRoot = this.fallback.repoMapRootDir;
    const projectMap = new Map<string, { canonicalRepoRoot: string; activeCount: number }>();

    const dirs = await fs.readdir(repoMapRoot, { withFileTypes: true }).catch(() => []);
    for (const d of dirs) {
      if (!d.isDirectory()) continue;
      const statePath = path.join(repoMapRoot, d.name, "_state.json");
      try {
        const raw = await fs.readFile(statePath, "utf8");
        const parsed = JSON.parse(raw) as { projectId?: string; canonicalRepoRoot?: string };
        const projectId = (parsed.projectId || d.name).trim();
        const canonicalRepoRoot = (parsed.canonicalRepoRoot || "").trim();
        if (projectId && canonicalRepoRoot) {
          projectMap.set(projectId, { canonicalRepoRoot, activeCount: 0 });
        }
      } catch {
        // 忽略无有效 _state.json 的目录
      }
    }

    const entries = await this.governanceStore.listEntries();
    for (const entry of entries) {
      if (entry.status !== "active" || entry.scope !== "project" || !entry.projectId) continue;
      const existing = projectMap.get(entry.projectId);
      if (existing) {
        existing.activeCount += 1;
      }
    }

    return [...projectMap.entries()]
      .map(([projectId, info]) => ({
        projectId,
        name: path.basename(info.canonicalRepoRoot) || projectId,
        canonicalRepoRoot: info.canonicalRepoRoot,
        activeCount: info.activeCount,
      }))
      .sort((a, b) => b.activeCount - a.activeCount || a.name.localeCompare(b.name));
  }

  /** 返回当日与累计记忆引擎用量快照（内存累计 + 防抖持久化）。 */
  getUsageStats(): MemoryUsageStats {
    return this.usageStatsStore.getSnapshot();
  }

  /**
   * 清理过期/全部回收站条目，并同步从 OpenViking 删除远端索引，防止本地索引移除后在语义检索中复活。
   */
  async purgeExpiredTrashAndSync(
    mode: "expired_only" | "all" = "expired_only",
    limit = 100,
    nowMs = Date.now(),
  ): Promise<string[]> {
    if (this.native) return [];
    const purged = await this.governanceStore.purgeExpiredTrashWithUris(nowMs, mode, limit);
    if (purged.length > 0) {
      this.invalidateSearchCache();
      if (this.client.isAvailable()) {
        for (const item of purged) {
          if (this.canAccessRemoteUri(item.uri)) await this.client.deleteFs(item.uri, false).catch(() => undefined);
        }
      }
    }
    return purged.map((item) => item.id);
  }

  async search(
    ctx: MemoryScopeContext,
    query: string,
    opts?: {
      scope?: MemoryScope;
      limit?: number;
      scoreThreshold?: number;
      signalSignature?: string;
      targetPaths?: readonly string[];
      hasActiveDecisionContext?: boolean;
      excludeStale?: boolean;
    },
  ): Promise<MemoryHit[]> {
    const res = await this.searchWithRoute(ctx, query, opts);
    return res.hits;
  }

  async searchWithRoute(
    ctx: MemoryScopeContext,
    query: string,
    opts?: {
      scope?: MemoryScope;
      limit?: number;
      scoreThreshold?: number;
      signalSignature?: string;
      targetPaths?: readonly string[];
      hasActiveDecisionContext?: boolean;
      excludeStale?: boolean;
      policy?: MemoryP1PolicyConfig;
      scopedEntries?: readonly MemoryEntryIndexRecord[];
    },
  ): Promise<{ hits: MemoryHit[]; searchRoute: MemorySearchRoute }> {
    await this.governanceStore.ensureLoaded();
    const cleanQuery = query.trim();
    const limit = Math.max(1, Math.min(20, opts?.limit ?? 5));
    const scoreThreshold =
      typeof opts?.scoreThreshold === "number" && Number.isFinite(opts.scoreThreshold)
        ? Math.max(0, Math.min(1, opts.scoreThreshold))
        : this.recallScoreThreshold;
    const userNamespace = this.userNamespace;
    const revision = this.connection.revision;
    const startGovRev = this.governanceStore.getRevision();
    const startAuthRev = this.getAuthRevision();
    const targetUris = allowedUriPrefixesForScope(ctx, opts?.scope, { userNamespace, remote: true });
    if (targetUris.length === 0) return { hits: [], searchRoute: "skipped" };

    const policy = opts?.policy ?? await this.policyFlagsStore.resolvePolicy(ctx.projectId);
    const useLocalFirst = policy.mode === "active" && policy.localFirstSearch;

    // 1. 低信号短口令直接跳过云端向量检索；若带审批/决策上下文则仅做零延迟本地约束补全
    if (cleanQuery && isTrivialRecallQuery(cleanQuery)) {
      this.usageStatsStore.record({ findSkippedLowSignal: 1 });
      if (opts?.hasActiveDecisionContext && useLocalFirst) {
        const localPrefixes = allowedUriPrefixesForScope(ctx, opts?.scope, { userNamespace });
        const entries = opts?.scopedEntries ?? await this.governanceStore.listScopedActiveEntries(ctx, localPrefixes);
        const localDecision = searchLocalScopedEntries(entries, cleanQuery, {
          scope: opts?.scope,
          limit,
          excludeStale: opts?.excludeStale,
          targetPaths: opts?.targetPaths,
        });
        return { hits: localDecision.hits, searchRoute: "skipped" };
      }
      return { hits: [], searchRoute: "skipped" };
    }

    if (cleanQuery && opts?.hasActiveDecisionContext && isDecisionConfirmationQuery(cleanQuery)) {
      this.usageStatsStore.record({ findSkippedLowSignal: 1 });
      const localPrefixes = allowedUriPrefixesForScope(ctx, opts?.scope, { userNamespace });
      const entries = opts?.scopedEntries ?? await this.governanceStore.listScopedActiveEntries(ctx, localPrefixes);
      const localDecision = searchLocalScopedEntries(entries, cleanQuery, {
        scope: opts?.scope,
        limit,
        excludeStale: opts?.excludeStale,
        targetPaths: opts?.targetPaths,
      });
      return { hits: localDecision.hits, searchRoute: "skipped" };
    }

    const cacheKey = [
      "v2",
      useLocalFirst ? "lf1" : "lf0",
      ctx.projectId ?? "",
      ctx.groupId ?? "",
      ctx.botId ?? "",
      userNamespace ?? "",
      startAuthRev,
      String(startGovRev),
      opts?.scope ?? "",
      String(limit),
      String(scoreThreshold),
      opts?.signalSignature ?? "",
      cleanQuery,
    ].join("\u0000");
    const nowMs = Date.now();
    const cached = cleanQuery ? this.searchCache.get(cacheKey) : undefined;
    if (cached) {
      if (cached.expiresAtMs > nowMs) {
        this.usageStatsStore.record({ findCacheHits: 1 });
        return {
          hits: cached.hits.map((h) => ({ ...h })),
          searchRoute: useLocalFirst ? "local_short_circuit" : "remote_merged",
        };
      }
      this.searchCache.delete(cacheKey);
    }

    // 2. 并发去重（同一问题同时唤醒多成员时仅发一次检索请求）
    if (cleanQuery) {
      const existingInFlight = this.inFlightSearches.get(cacheKey);
      if (existingInFlight) {
        this.usageStatsStore.record({ findCacheHits: 1 });
        const shared = await existingInFlight;
        return {
          hits: shared.hits.map((h) => ({ ...h })),
          searchRoute: shared.searchRoute,
        };
      }
    }

    const runFallbackOnDisk = async (): Promise<MemoryHit[]> => {
      const fallbackHits = await this.fallback.search(ctx, cleanQuery, { scope: opts?.scope, limit, userNamespace });
      const enriched: MemoryHit[] = [];
      for (const hit of fallbackHits) {
        if (isNoisyRecallUri(hit.uri)) continue;
        const localMeta = await this.governanceStore.getEntryByUri(hit.uri);
        if (localMeta && (localMeta.status === "forgotten" || localMeta.status === "superseded")) {
          continue;
        }
        enriched.push({
          ...hit,
          ...(localMeta
            ? {
                id: localMeta.id,
                version: localMeta.version,
                kind: localMeta.kind,
                pinned: localMeta.pinned,
                ...(localMeta.applicability ? { applicability: localMeta.applicability } : {}),
              }
            : {}),
        });
      }
      if (startGovRev !== this.governanceStore.getRevision() || startAuthRev !== this.getAuthRevision()) {
        return [];
      }
      return enriched.slice(0, limit);
    };

    const mapRemoteResponse = async (res: Awaited<ReturnType<OpenVikingClient["find"]>>): Promise<MemoryHit[]> => {
      if (revision !== this.connection.revision) return [];
      const merged = [
        ...(res.memories ?? []),
        ...(res.resources ?? []),
        ...(res.skills ?? []),
      ];
      const hits: MemoryHit[] = [];
      const seen = new Set<string>();
      for (const rawHit of merged) {
        const mapped = mapOpenVikingHit(rawHit);
        if (!mapped || seen.has(mapped.uri)) continue;
        if (!this.connection.canAccessRemoteUri(mapped.uri) || !isUriAllowedForScope(mapped.uri, ctx, { userNamespace })) continue;
        if (isNoisyRecallUri(mapped.uri)) continue;
        if (mapped.score < scoreThreshold) continue;
        if (opts?.scope && mapped.scope !== opts.scope) continue;
        const localMeta = await this.governanceStore.getEntryByUri(mapped.uri);
        if (localMeta && (localMeta.status === "forgotten" || localMeta.status === "superseded")) {
          continue;
        }
        if (await this.tombstoneCache.isHidden(mapped.uri)) {
          continue;
        }
        seen.add(mapped.uri);
        const effectiveStatus = localMeta?.status === "stale" || localMeta?.status === "active"
          ? localMeta.status
          : mapped.status;
        hits.push({
          ...mapped,
          ...(localMeta
            ? {
                id: localMeta.id,
                version: localMeta.version,
                kind: localMeta.kind,
                pinned: localMeta.pinned,
                ...(localMeta.applicability ? { applicability: localMeta.applicability } : {}),
              }
            : {}),
          status: effectiveStatus === "stale" ? "stale" : mapped.status,
          score: effectiveStatus === "stale" && mapped.status !== "stale"
            ? mapped.score * 0.65
            : mapped.score,
          ...(localMeta?.staleReason ? { staleReason: localMeta.staleReason } : {}),
        });
      }
      const defendedHits = applyRemoteRecallNoiseDefense(hits, {
        query: cleanQuery,
      });
      if (
        revision !== this.connection.revision
        || startGovRev !== this.governanceStore.getRevision()
        || startAuthRev !== this.getAuthRevision()
      ) {
        return [];
      }
      return defendedHits.slice(0, limit);
    };

    const runSearch = async (): Promise<{
      hits: MemoryHit[];
      searchRoute: MemorySearchRoute;
      skipCacheWrite?: boolean;
    }> => {
      let localRes: { hits: MemoryHit[]; exactPathHit: boolean } = { hits: [], exactPathHit: false };
      if (useLocalFirst && cleanQuery) {
        const localPrefixes = allowedUriPrefixesForScope(ctx, opts?.scope, { userNamespace });
        const entries = opts?.scopedEntries ?? await this.governanceStore.listScopedActiveEntries(ctx, localPrefixes);
        localRes = searchLocalScopedEntries(entries, cleanQuery, {
          scope: opts?.scope,
          limit,
          excludeStale: opts?.excludeStale,
          targetPaths: opts?.targetPaths,
        });
        const isComplexOpenQuery =
          cleanQuery.length > LOCAL_SHORT_CIRCUIT_MAX_QUERY_CHARS
          || COMPLEX_QUERY_RE.test(cleanQuery);
        const canShortCircuit =
          !isComplexOpenQuery
          && (
            (localRes.exactPathHit && localRes.hits.length >= 1)
            || (localRes.hits.length >= 2 && localRes.hits[0]!.score >= LOCAL_SHORT_CIRCUIT_MIN_SCORE)
          );
        if (canShortCircuit) {
          this.usageStatsStore.record({ findLocalShortCircuit: 1 });
          return {
            hits: localRes.hits.slice(0, limit),
            searchRoute: "local_short_circuit",
          };
        }
      }

      if (this.remoteReady() && cleanQuery) {
        const startedAt = Date.now();
        this.usageStatsStore.record({ findCalls: 1, findRemoteCalled: 1 });

        if (useLocalFirst) {
          const remotePromise = (async () => {
            const res = await this.client.find({
              query: cleanQuery,
              targetUri: targetUris,
              limit,
              scoreThreshold,
            });
            const hits = await mapRemoteResponse(res);
            return { hits, latencyMs: Math.max(0, Date.now() - startedAt) };
          })();

          let softTimer: ReturnType<typeof setTimeout> | undefined;
          const outcome = await Promise.race([
            remotePromise
              .then((res) => ({ kind: "settled" as const, res }))
              .catch((err: unknown) => ({ kind: "error" as const, err })),
            new Promise<{ kind: "soft_timeout" }>((resolve) => {
              softTimer = setTimeout(() => resolve({ kind: "soft_timeout" }), policy.remoteSoftTimeoutMs);
              softTimer.unref?.();
            }),
          ]);
          if (softTimer) clearTimeout(softTimer);

          if (outcome.kind === "soft_timeout") {
            this.usageStatsStore.record({
              findRemoteSoftTimeout: 1,
              totalFindLatencyMs: Math.max(0, Date.now() - startedAt),
            });
            // 迟到结果严禁修改已发送请求；仅当版本与授权均未变化时异步回填 searchCache 供后续复用
            void remotePromise.then(
              (late) => {
                const revOk =
                  revision === this.connection.revision
                  && startGovRev === this.governanceStore.getRevision()
                  && startAuthRev === this.getAuthRevision();
                if (!revOk || late.hits.length === 0) return;
                if (this.searchCache.size >= SEARCH_CACHE_MAX_ENTRIES) {
                  const oldestKey = this.searchCache.keys().next().value;
                  if (oldestKey !== undefined) this.searchCache.delete(oldestKey);
                }
                this.searchCache.set(cacheKey, {
                  expiresAtMs: Date.now() + SEARCH_CACHE_TTL_MS,
                  hits: late.hits.map((h) => ({ ...h })),
                });
              },
              () => undefined,
            );
            const fallbackLocal = localRes.hits.length > 0 ? localRes.hits.slice(0, limit) : await runFallbackOnDisk();
            return {
              hits: fallbackLocal.map((h) => ({ ...h })),
              searchRoute: "remote_timeout_fallback",
              skipCacheWrite: true,
            };
          }

          if (outcome.kind === "error") {
            this.usageStatsStore.record({
              findRemoteErrorFallback: 1,
              totalFindLatencyMs: Math.max(0, Date.now() - startedAt),
            });
            this.onLog?.(
              `[memory-bridge] OpenViking 检索降级至本地 Markdown: ${
                outcome.err instanceof Error ? outcome.err.message : String(outcome.err)
              }`,
            );
            const fallbackLocal = localRes.hits.length > 0 ? localRes.hits.slice(0, limit) : await runFallbackOnDisk();
            return { hits: fallbackLocal, searchRoute: "local_fallback" };
          }

          this.usageStatsStore.record({ totalFindLatencyMs: outcome.res.latencyMs });
          if (outcome.res.hits.length === 0) {
            this.usageStatsStore.record({ findRemoteEmpty: 1 });
            return { hits: [], searchRoute: "remote_merged" };
          }
          // 合并远端高精度命中与本地高分约束命中
          const byUri = new Map<string, MemoryHit>();
          for (const h of outcome.res.hits) byUri.set(h.uri, h);
          for (const lh of localRes.hits) {
            if (lh.score >= scoreThreshold && !byUri.has(lh.uri)) {
              byUri.set(lh.uri, lh);
            }
          }
          const combined = [...byUri.values()].sort((a, b) => b.score - a.score).slice(0, limit);
          return { hits: combined, searchRoute: "remote_merged" };
        }

        try {
          const res = await this.client.find({
            query: cleanQuery,
            targetUri: targetUris,
            limit,
            scoreThreshold,
          });
          this.usageStatsStore.record({ totalFindLatencyMs: Math.max(0, Date.now() - startedAt) });
          const hits = await mapRemoteResponse(res);
          if (hits.length === 0) {
            this.usageStatsStore.record({ findRemoteEmpty: 1 });
          }
          return { hits, searchRoute: "remote_merged" };
        } catch (err) {
          this.usageStatsStore.record({
            findRemoteErrorFallback: 1,
            totalFindLatencyMs: Math.max(0, Date.now() - startedAt),
          });
          this.onLog?.(
            `[memory-bridge] OpenViking 检索降级至本地 Markdown: ${
              err instanceof Error ? err.message : String(err)
            }`,
          );
        }
      }

      if (useLocalFirst && localRes.hits.length > 0) {
        return { hits: localRes.hits.slice(0, limit), searchRoute: "local_fallback" };
      }
      const diskHits = await runFallbackOnDisk();
      return { hits: diskHits, searchRoute: "local_fallback" };
    };

    const promise = runSearch();
    if (cleanQuery) {
      this.inFlightSearches.set(cacheKey, promise);
    }
    try {
      const results = await promise;
      const revUnchanged =
        startGovRev === this.governanceStore.getRevision()
        && startAuthRev === this.getAuthRevision();
      if (cleanQuery && revUnchanged && !results.skipCacheWrite && this.inFlightSearches.get(cacheKey) === promise) {
        if (this.searchCache.size >= SEARCH_CACHE_MAX_ENTRIES) {
          const oldestKey = this.searchCache.keys().next().value;
          if (oldestKey !== undefined) this.searchCache.delete(oldestKey);
        }
        this.searchCache.set(cacheKey, {
          expiresAtMs: Date.now() + SEARCH_CACHE_TTL_MS,
          hits: results.hits.map((h) => ({ ...h })),
        });
      }
      return revUnchanged
        ? { hits: results.hits, searchRoute: results.searchRoute }
        : { hits: [], searchRoute: results.searchRoute };
    } finally {
      if (cleanQuery && this.inFlightSearches.get(cacheKey) === promise) {
        this.inFlightSearches.delete(cacheKey);
      }
    }
  }

  async read(
    ctx: MemoryScopeContext,
    uri: string,
    level: "abstract" | "overview" | "full" = "full",
    opts?: { recordRead?: boolean },
  ): Promise<string> {
    const normalized = normalizeVikingUri(uri);
    const revision = this.connection.revision;
    const userScope = { userNamespace: this.userNamespace };
    if (!isUriAllowedForScope(normalized, ctx, userScope)) {
      throw new Error("memory_uri_forbidden");
    }

    let content = "";
    if (this.canAccessRemoteUri(normalized)) {
      try {
        if (level === "abstract") {
          content = await this.client.readAbstract(normalized);
        } else if (level === "overview") {
          content = await this.client.readOverview(normalized);
        } else {
          content = await this.client.readContent(normalized);
        }
      } catch {
        // 读取失败回落本地缓存
      }
    }

    if (revision !== this.connection.revision) throw new Error("memory_uri_scope_changed");
    if (!content) {
      content = await this.fallback.read(ctx, normalized, level, userScope);
    }

    if (opts?.recordRead !== false && !normalized.includes("/repo-map/") && content.trim().length > 0) {
      await this.governanceStore.ensureLoaded().catch(() => undefined);
      this.governanceStore.recordReadAdoption(normalized);
    }
    return content;
  }

  async repoMap(
    ctx: MemoryScopeContext,
    opts?: { focusPath?: string; query?: string },
  ): Promise<string> {
    if (!ctx.projectId) return "";
    // Repo Map 统一走本地高速缓存读取，不再触发远端 OpenViking 读/向量开销
    const local = await this.fallback.readRepoMap(ctx.projectId, opts);
    if (local) return local;

    if (ctx.canonicalRepoRoot) {
      await this.repoMapSync.syncNow(ctx.canonicalRepoRoot, "manual").catch(() => undefined);
      return await this.fallback.readRepoMap(ctx.projectId, opts);
    }
    return "";
  }

  async confirmMemoryDelivery(
    input: ConfirmMemoryDeliveryInput,
  ): Promise<ConfirmMemoryDeliveryResult> {
    const res = await this.governanceStore.confirmDeliveryHits(input);
    if (input.accepted && input.shadowReplay !== true && input.sessionId && input.entries.length > 0) {
      const policy = await this.policyFlagsStore.resolvePolicy(input.ctx?.projectId);
      // 影子模式严禁写入 InjectionLedger
      if (policy.mode === "active" && policy.incrementalDedupe) {
        const scopeKey =
          input.scopeKey
          ?? (input.ctx ? buildInjectionScopeKey(input.ctx, this.userNamespace) : undefined);
        if (scopeKey) {
          this.injectionLedger.recordConfirmedDelivery({
            requestId: input.requestId,
            contextGeneration: input.contextGeneration,
            scopeKey,
            sessionId: input.sessionId,
            contextEpoch: input.contextEpoch ?? 0,
            turnSeq: input.turnSeq ?? 1,
            accepted: input.accepted,
            shadowReplay: input.shadowReplay,
            entries: input.entries.map((entry) => ({
              uri: entry.uri,
              version: entry.version,
              representation: entry.representation ?? "full_abstract",
              sentAbstract: entry.sentAbstract ?? "",
              category:
                entry.category
                ?? (entry.mandatory ? "mandatory_rule" : "relevant_conclusion"),
              mandatory: Boolean(entry.mandatory),
            })),
          });
        }
      }
    }
    return res;
  }

  async assemblePromptContextStructured(
    ctx: MemoryScopeContext,
    query: string,
    maxCharsOrOpts?: number | MemoryPromptAssembleOptions,
  ): Promise<AssembleMemoryPromptResult & { trace: MemoryRecallTrace }> {
    const startedAt = Date.now();
    const opts: MemoryPromptAssembleOptions = typeof maxCharsOrOpts === "number"
      ? { maxChars: maxCharsOrOpts }
      : (maxCharsOrOpts ?? {});
    const maxChars = opts.maxChars;
    const hardMaxChars = opts.hardMaxChars;
    const includeRepoMap = opts.includeRepoMap !== false;
    const includeToolHint = opts.includeToolHint !== false;
    const supportsMemoryTools = opts.supportsMemoryTools ?? includeToolHint;
    const excludeStale = opts.excludeStale !== false;
    const snippetMaxChars = opts.snippetMaxChars;
    const signalSignature = opts.signalSignature ?? computeRecallSignalSignature(query, opts.targetPaths);

    await this.governanceStore.ensureLoaded();
    const policy = await this.policyFlagsStore.resolvePolicy(ctx.projectId);
    const isActive = policy.mode === "active";
    const isShadow = policy.mode === "shadow";
    const useIncrementalDedupe = isActive && policy.incrementalDedupe;
    const useCompactRepoMap = isActive && policy.compactRepoMapAndMemory;
    const pureTrivialConfirm =
      useIncrementalDedupe && !opts.isSessionReset && !opts.contextCompacted
      && isTrivialRecallQuery(query) && opts.hasActiveDecisionContext !== true;
    const scopeKey = buildInjectionScopeKey(ctx, this.userNamespace);
    const contextEpoch = opts.contextEpoch ?? 0;
    const turnSeq = opts.turnSeq ?? 1;

    const prefixes = allowedUriPrefixesForScope(ctx, undefined, { userNamespace: this.userNamespace });
    const scopedEntries = await this.governanceStore.listScopedActiveEntries(ctx, prefixes);
    const scopedActiveEntries = scopedEntries.filter((entry) => !isNoisyRecallUri(entry.uri));

    const toHit = (
      entry: MemoryEntryIndexRecord,
      score: number,
      categoryHint: MemoryHit["categoryHint"],
      extra?: { pointerOnly?: boolean; mandatory?: boolean },
    ): MemoryHit => ({
      id: entry.id,
      uri: entry.uri,
      version: entry.version,
      title: entry.title,
      scope: entry.scope,
      tier: entry.tier,
      kind: entry.kind,
      status: "active",
      pinned: Boolean(entry.pinned),
      mandatory: extra?.mandatory ?? (categoryHint === "mandatory_rule"),
      ...(extra?.pointerOnly ? { pointerOnly: true } : {}),
      ...(entry.applicability ? { applicability: entry.applicability } : {}),
      categoryHint,
      score,
      abstract: entry.compactAbstract?.trim() || entry.abstract,
      ...(entry.overview ? { overview: entry.overview } : {}),
      ...(entry.relatedPaths.length > 0 ? { relatedPaths: entry.relatedPaths } : {}),
      ...(entry.sourceCommit ? { sourceCommit: entry.sourceCommit } : {}),
    });

    const omittedCounts = {
      budget: 0,
      duplicate: 0,
      stale: 0,
      superseded: 0,
      inapplicable: 0,
    };

    // Tier 1：强制规则（有界全量扫描：Pinned ≤ 200 + 未置顶 L3 ≤ 50），先 0-LLM 过滤再分层排序限量（上限 12，超额转 pointerOnly）
    const MAX_SCOPED_PINNED_SCAN = 200;
    const MAX_SCOPED_UNPINNED_L3_SCAN = 50;
    const MAX_ACTIVE_MANDATORY_FULL = 12;

    const pinnedEntries = scopedActiveEntries
      .filter((entry) => entry.pinned)
      .sort((a, b) => b.updatedAt.localeCompare(a.updatedAt))
      .slice(0, MAX_SCOPED_PINNED_SCAN);
    const unpinnedL3Entries = scopedActiveEntries
      .filter((entry) => !entry.pinned && entry.tier === "L3_CONSTITUTION")
      .sort((a, b) => b.updatedAt.localeCompare(a.updatedAt))
      .slice(0, MAX_SCOPED_UNPINNED_L3_SCAN);

    const applicableMandatory: Array<{
      entry: MemoryEntryIndexRecord;
      rank: number;
      lastAccessMs: number;
    }> = [];
    const uncertainPointerHits: MemoryHit[] = [];
    let mandatoryCandidatesCount = 0;

    for (const entry of [...pinnedEntries, ...unpinnedL3Entries]) {
      mandatoryCandidatesCount += 1;
      const match = evaluateRuleApplicability({
        applicability: entry.applicability,
        query,
        targetPaths: opts.targetPaths,
      });
      if (match.verdict === "skipped_inapplicable") {
        omittedCounts.inapplicable += 1;
        continue;
      }
      if (match.verdict === "uncertain_pointer") {
        uncertainPointerHits.push(
          toHit(entry, 1.0, "mandatory_rule", { pointerOnly: true, mandatory: false }),
        );
        continue;
      }
      const rank =
        entry.pinned && entry.applicability?.mode === "conditional" && match.verdict === "matched_full"
          ? 0
          : entry.tier === "L3_CONSTITUTION" && match.verdict === "matched_full"
            ? 1
            : entry.pinned && entry.applicability?.mode === "always"
              ? 2
              : entry.pinned && !entry.applicability
                ? 3
                : 4;
      applicableMandatory.push({
        entry,
        rank,
        lastAccessMs: getEntryLastAccessMs(entry),
      });
    }

    applicableMandatory.sort((a, b) => {
      if (a.rank !== b.rank) return a.rank - b.rank;
      if (a.lastAccessMs !== b.lastAccessMs) return b.lastAccessMs - a.lastAccessMs;
      return b.entry.updatedAt.localeCompare(a.entry.updatedAt);
    });

    const mandatoryHits: MemoryHit[] = [];
    for (let i = 0; i < applicableMandatory.length; i += 1) {
      const { entry } = applicableMandatory[i]!;
      if (i < MAX_ACTIVE_MANDATORY_FULL) {
        mandatoryHits.push(
          toHit(entry, entry.pinned ? 1.5 : 1.35, "mandatory_rule", {
            mandatory: entry.tier === "L3_CONSTITUTION" || Boolean(entry.applicability),
          }),
        );
      } else {
        mandatoryHits.push(
          toHit(entry, 1.0, "mandatory_rule", { pointerOnly: true, mandatory: false }),
        );
      }
    }
    mandatoryHits.push(...uncertainPointerHits);

    // Tier 3：成员经验与成员项目规范（排在直接相关结论之后，防止无条件成员定额挤占语义命中）
    const memberEntries = !pureTrivialConfirm && ctx.botId && ctx.projectId
      ? scopedActiveEntries
          .filter(
            (entry) =>
              !entry.pinned
              && entry.tier !== "L3_CONSTITUTION"
              && entry.scope === "bot_project"
              && (entry.kind === "rule" || entry.kind === "convention" || entry.kind === "experience"),
          )
          .sort((a, b) => {
            const aRule = a.kind === "rule" || a.kind === "convention" ? 1 : 0;
            const bRule = b.kind === "rule" || b.kind === "convention" ? 1 : 0;
            return bRule - aRule || b.updatedAt.localeCompare(a.updatedAt);
          })
          .slice(0, 3)
      : [];
    const memberHits: MemoryHit[] = [];
    let memberCandidatesCount = 0;
    for (const entry of memberEntries) {
      memberCandidatesCount += 1;
      const match = evaluateRuleApplicability({
        applicability: entry.applicability,
        query,
        targetPaths: opts.targetPaths,
      });
      if (match.verdict === "skipped_inapplicable") {
        omittedCounts.inapplicable += 1;
        continue;
      }
      if (match.verdict === "uncertain_pointer") {
        memberHits.push(
          toHit(entry, 0.9, "member_experience", { pointerOnly: true, mandatory: false }),
        );
        continue;
      }
      memberHits.push(toHit(entry, 1.1, "member_experience"));
    }

    const codeLocationNeeded = hasCodeLocationIntent(query, opts.targetPaths);
    const shouldLoadRepoMap =
      includeRepoMap
      && Boolean(ctx.projectId)
      && !pureTrivialConfirm
      && (!useCompactRepoMap || codeLocationNeeded);

    const readRepoMapForAssembly = async (): Promise<string> => {
      if (!shouldLoadRepoMap || !ctx.projectId) return "";
      if (useCompactRepoMap || isShadow) {
        // P1-B/Shadow：仅读本地 _index.md 缓存，不触发阻塞式全仓扫描
        return await this.fallback.readRepoMapIndexOnly(ctx.projectId).catch(() => "");
      }
      return await this.repoMap(ctx).catch(() => "");
    };

    const [repoMapIndex, searchOutcome] = await Promise.all([
      readRepoMapForAssembly(),
      query.trim() && !pureTrivialConfirm
        ? this.searchWithRoute(ctx, query, {
            limit: 5,
            signalSignature,
            targetPaths: opts.targetPaths,
            hasActiveDecisionContext: opts.hasActiveDecisionContext,
            excludeStale,
            policy,
            scopedEntries: scopedActiveEntries,
          }).catch(() => ({ hits: [] as MemoryHit[], searchRoute: "local_fallback" as MemorySearchRoute }))
        : Promise.resolve({ hits: [] as MemoryHit[], searchRoute: "skipped" as MemorySearchRoute }),
    ]);

    const searchedHits = searchOutcome.hits;
    const commitMatch = /headCommit:\s*`([a-f0-9]+)`/i.exec(repoMapIndex);
    const currentRepoMapCommit = commitMatch?.[1];
    const skipRepoMap = Boolean(
      opts.skipRepoMapIfCommit
      && currentRepoMapCommit
      && currentRepoMapCommit === opts.skipRepoMapIfCommit,
    );

    let effectiveRepoMapIndex = skipRepoMap ? "" : repoMapIndex;
    let compactRepoMapUsed = false;
    if (useCompactRepoMap && !skipRepoMap && includeRepoMap && ctx.projectId && codeLocationNeeded) {
      effectiveRepoMapIndex = formatCompactRepoMap({
        projectId: ctx.projectId,
        indexMarkdown: repoMapIndex,
        query,
        targetPaths: opts.targetPaths,
      }).text;
      compactRepoMapUsed = Boolean(effectiveRepoMapIndex);
    }

    // Tier 2：直接相关语义命中（保留 id/version，并作为 relevant_conclusion 优先预留预算）
    const relevantHits: MemoryHit[] = [];
    let relevantCandidatesCount = 0;
    for (const hit of searchedHits) {
      if (isNoisyRecallUri(hit.uri)) continue;
      relevantCandidatesCount += 1;
      const localMeta = hit.id
        ? await this.governanceStore.getEntryById(hit.id)
        : await this.governanceStore.getEntryByUri(hit.uri);
      const effectiveApp = localMeta?.applicability ?? hit.applicability;
      if (effectiveApp) {
        const match = evaluateRuleApplicability({
          applicability: effectiveApp,
          query,
          targetPaths: opts.targetPaths,
        });
        if (match.verdict === "skipped_inapplicable") {
          omittedCounts.inapplicable += 1;
          continue;
        }
      }
      relevantHits.push({
        ...hit,
        ...(localMeta
          ? {
              id: localMeta.id,
              version: localMeta.version,
              kind: localMeta.kind,
              pinned: localMeta.pinned,
              ...(localMeta.applicability ? { applicability: localMeta.applicability } : {}),
            }
          : {}),
        categoryHint: (hit.pinned || localMeta?.pinned || hit.tier === "L3_CONSTITUTION")
          ? "mandatory_rule"
          : "relevant_conclusion",
      });
    }

    const candidateCount = mandatoryCandidatesCount + relevantCandidatesCount + memberCandidatesCount;
    let effectiveMandatoryHits = mandatoryHits;
    let trivialSkippedDuplicateCount = 0;
    if (pureTrivialConfirm) {
      // 纯短确认（无审批/决策上下文）：不重复塞常规记忆；已在账本中的规则允许跳过以保持 0~80 tokens
      const remainingMandatory: MemoryHit[] = [];
      let estBytes = 40; // section header 预留
      for (const hit of mandatoryHits) {
        if (
          opts.sessionId
          && !opts.isSessionReset
          && !opts.contextCompacted
          && this.injectionLedger.hasSessionInjectedUri(scopeKey, opts.sessionId, contextEpoch, hit.uri)
        ) {
          trivialSkippedDuplicateCount += 1;
          continue;
        }
        const pointerLineBytes = Buffer.byteLength(`- [置顶] [${hit.scope}] **${hit.title}** (\`${hit.uri}\`)\n`, "utf8");
        if (estBytes + pointerLineBytes <= 240) {
          remainingMandatory.push({ ...hit, pointerOnly: true, mandatory: false });
          estBytes += pointerLineBytes;
        }
      }
      effectiveMandatoryHits = remainingMandatory;
      omittedCounts.duplicate += trivialSkippedDuplicateCount;
    }

    const authorizedCandidates = pureTrivialConfirm
      ? effectiveMandatoryHits
      : [...effectiveMandatoryHits, ...relevantHits, ...memberHits];
    const eligibleHits: MemoryHit[] = [];
    for (const hit of authorizedCandidates) {
      if (hit.status === "superseded") {
        omittedCounts.superseded += 1;
        continue;
      }
      if (excludeStale && hit.status === "stale") {
        omittedCounts.stale += 1;
        continue;
      }
      eligibleHits.push(hit);
    }

    const createLedgerEvaluator = (enabled: boolean) => {
      if (!enabled || !opts.sessionId || pureTrivialConfirm) return undefined;
      return ({
        hit,
        category,
        rendered,
      }: {
        hit: MemoryHit;
        category: MemoryPromptItemCategory;
        rendered: { representation: "full_abstract" | "short_abstract" | "pointer"; sentAbstract: string };
      }) =>
        this.injectionLedger.evaluateEntry({
          scopeKey,
          sessionId: opts.sessionId,
          contextEpoch,
          turnSeq,
          isSessionReset: opts.isSessionReset,
          contextCompacted: opts.contextCompacted,
          dedupeRefreshTurns: policy.dedupeRefreshTurns,
          mandatoryAnchorTurns: policy.mandatoryAnchorTurns,
          uri: hit.uri,
          version: hit.version,
          category,
          mandatory: Boolean(hit.mandatory),
          representation: rendered.representation,
          sentAbstract: rendered.sentAbstract,
        });
    };

    const assembled = assembleMemoryPromptContextStructured({
      repoMapIndex: effectiveRepoMapIndex,
      compactRepoMap: compactRepoMapUsed,
      hits: eligibleHits,
      maxChars,
      hardMaxChars,
      includeToolHint,
      suppressToolHint: pureTrivialConfirm,
      supportsMemoryTools,
      snippetMaxChars,
      dedupeEvaluator: createLedgerEvaluator(useIncrementalDedupe),
    });

    for (const item of assembled.omitted) {
      if (item.reason === "duplicate") omittedCounts.duplicate += 1;
      else if (item.reason === "stale") omittedCounts.stale += 1;
      else if (item.reason === "superseded") omittedCounts.superseded += 1;
      else if (item.reason === "inapplicable") omittedCounts.inapplicable += 1;
      else omittedCounts.budget += 1;
    }

    let p1Shadow: MemoryRecallTrace["p1Shadow"];
    if (isShadow) {
      // 影子模式：在同一授权候选集上纯只读旁路模拟 P1，严禁修改 Prompt/Ledger/缓存/蒸馏
      const shadowPureTrivial =
        policy.incrementalDedupe && isTrivialRecallQuery(query) && opts.hasActiveDecisionContext !== true;
      const shadowRepoMap =
        policy.compactRepoMapAndMemory && !skipRepoMap && includeRepoMap && ctx.projectId && codeLocationNeeded
          ? formatCompactRepoMap({
              projectId: ctx.projectId,
              indexMarkdown: repoMapIndex,
              query,
              targetPaths: opts.targetPaths,
            }).text
          : policy.compactRepoMapAndMemory
            ? ""
            : effectiveRepoMapIndex;
      const shadowHits = shadowPureTrivial
        ? eligibleHits.filter((h) => h.categoryHint === "mandatory_rule").slice(0, 1).map((h) => ({ ...h, pointerOnly: true }))
        : eligibleHits;
      const shadowAssembled = assembleMemoryPromptContextStructured({
        repoMapIndex: shadowRepoMap,
        compactRepoMap: Boolean(shadowRepoMap && policy.compactRepoMapAndMemory),
        hits: shadowHits,
        maxChars,
        hardMaxChars,
        includeToolHint,
        suppressToolHint: shadowPureTrivial,
        supportsMemoryTools,
        snippetMaxChars,
        dedupeEvaluator: createLedgerEvaluator(policy.incrementalDedupe),
      });
      const shadowDupCount = shadowAssembled.omitted.filter((o) => o.reason === "duplicate").length;
      let shadowSearchRoute: MemorySearchRoute = searchOutcome.searchRoute;
      if (policy.localFirstSearch && query.trim() && !isTrivialRecallQuery(query)) {
        const localCheck = searchLocalScopedEntries(scopedActiveEntries, query, {
          limit: 5,
          excludeStale,
          targetPaths: opts.targetPaths,
        });
        const complex =
          query.trim().length > LOCAL_SHORT_CIRCUIT_MAX_QUERY_CHARS || COMPLEX_QUERY_RE.test(query);
        if (
          !complex
          && ((localCheck.exactPathHit && localCheck.hits.length >= 1)
            || (localCheck.hits.length >= 2 && localCheck.hits[0]!.score >= LOCAL_SHORT_CIRCUIT_MIN_SCORE))
        ) {
          shadowSearchRoute = "local_short_circuit";
        }
      }
      p1Shadow = {
        baselineEstimatedTokens: assembled.estimatedTokens,
        candidateEstimatedTokens: shadowAssembled.estimatedTokens,
        savedTokens: Math.max(0, assembled.estimatedTokens - shadowAssembled.estimatedTokens),
        duplicateOmitted: shadowDupCount,
        searchRoute: shadowSearchRoute,
      };
    }

    // 组装阶段只计算候选与实际注入轨迹，严禁直接累加曝光/注入计数；由实际发送方在下游接受后幂等确认。
    const trace: MemoryRecallTrace = {
      schemaVersion: 2,
      mode: this.client.isConfigured() ? this.mode() : "disabled",
      searchRoute: pureTrivialConfirm ? "skipped" : searchOutcome.searchRoute,
      repoMapIncluded: assembled.repoMapIncluded,
      ...(assembled.repoMapIncluded && currentRepoMapCommit ? { repoMapCommit: currentRepoMapCommit } : {}),
      estimatedTokens: assembled.estimatedTokens,
      estimator: assembled.estimator,
      budgetUsed: assembled.budgetUsed,
      budgetUnit: assembled.budgetUnit,
      candidateCount,
      omittedCounts,
      delivery: "unknown",
      ...(assembled.pauseRequired
        ? {
            pauseRequired: true,
            missingMandatoryRuleUris: assembled.missingMandatoryRules.map((rule) => rule.uri),
          }
        : {}),
      ...(p1Shadow ? { p1Shadow } : {}),
      latencyMs: Date.now() - startedAt,
      recalledEntries: assembled.included.map((item) => ({
        ...(item.id ? { id: item.id } : {}),
        uri: item.uri,
        ...(item.version !== undefined ? { version: item.version } : {}),
        title: item.title,
        scope: item.scope,
        status: item.status === "stale" ? "stale" : item.status === "superseded" ? "superseded" : "active",
        pinned: item.pinned,
        category: item.category,
        mandatory: item.category === "mandatory_rule" && item.representation === "full_abstract",
        representation: item.representation,
        abstract: item.sentAbstract,
        ...(item.staleReason ? { staleReason: item.staleReason } : {}),
      })),
    };

    return { ...assembled, trace };
  }

  async assemblePromptContextWithTrace(
    ctx: MemoryScopeContext,
    query: string,
    maxCharsOrOpts?: number | MemoryPromptAssembleOptions,
  ): Promise<{ promptText: string; trace: MemoryRecallTrace }> {
    const { promptText, trace } = await this.assemblePromptContextStructured(ctx, query, maxCharsOrOpts);
    return { promptText, trace };
  }

  async assemblePromptContext(
    ctx: MemoryScopeContext,
    query: string,
    maxCharsOrOpts?: number | MemoryPromptAssembleOptions,
  ): Promise<string> {
    const { promptText } = await this.assemblePromptContextWithTrace(ctx, query, maxCharsOrOpts);
    return promptText;
  }

  async proposeInternal(
    ctx: MemoryScopeContext,
    input: MemoryProposalInput,
    opts?: {
      explicitScope?: MemoryScope;
      skipFingerprint?: boolean;
      forceCreate?: boolean;
      pinned?: boolean;
      sourceBotId?: string;
      legacySourceKey?: string;
      fromBatchDistill?: boolean;
    },
  ): Promise<
    MemoryProposalResult & {
      outcome: "written" | "merged" | "pending_approval" | "suppressed" | "conflict_detected";
      entry?: MemoryEntryIndexRecord;
      proposal?: ConstitutionProposal;
      conflictId?: string;
      redactedSecretCount: number;
    }
  > {
    await this.governanceStore.ensureLoaded();
    const titleRedacted = redactWithSecretCount(input.title);
    const contentRedacted = redactWithSecretCount(input.content);
    const safeTitle = titleRedacted.text.trim().slice(0, 120);
    const safeContent = contentRedacted.text.trim().slice(0, 8_000);
    const redactedSecretCount = titleRedacted.redactedSecretCount + contentRedacted.redactedSecretCount;

    if (!safeTitle || contentRedacted.meaningfulChars < 4) {
      if (redactedSecretCount > 0) {
        throw new MemoryGovernanceError(
          "检测到敏感凭据，已安全拦截未入库。",
          "memory_secret_blocked",
          422,
        );
      }
      throw new Error("memory_proposal_empty");
    }

    const revision = this.connection.revision;
    if (this.native && (input.promoteToConstitution || opts?.fromBatchDistill)) {
      throw new MemoryGovernanceError("当前由 OpenViking 托管记忆，本地治理已停用", "openviking_native_managed", 409);
    }
    if (input.promoteToConstitution === true) {
      if (!opts?.skipFingerprint) {
        const matched = this.governanceStore.fingerprintMatcher.match({
          scope: ctx.projectId ? "project" : ctx.botId ? "bot_global" : "user",
          projectId: ctx.projectId,
          groupId: ctx.groupId,
          botId: ctx.botId,
          title: safeTitle,
          content: safeContent,
        });
        if (matched) {
          this.onLog?.(`[memory-bridge] 命中防复燃指纹 (${matched.id})，已静默拦截 L3 提案: ${safeTitle}`);
          return {
            id: matched.id,
            status: "pending_approval",
            outcome: "suppressed",
            redactedSecretCount,
          };
        }
      }

      const created = await this.constitutionApplier.createProposalWithResult({
        targetType: ctx.projectId ? "project_constitution" : "bot_global_promotion",
        title: safeTitle,
        content: safeContent,
        kind: input.kind,
        scopeContext: {
          ...(ctx.projectId ? { projectId: ctx.projectId } : {}),
          ...(ctx.botId ? { botId: ctx.botId } : {}),
          ...(ctx.groupId ? { groupId: ctx.groupId } : {}),
        },
        rationale: "任务执行中提炼的宪法级规则建议",
        evidence: {
          ...(input.relatedPaths && input.relatedPaths.length > 0
            ? { relatedPaths: input.relatedPaths.slice(0, 12) }
            : {}),
          ...(input.sourceRef ? { sourceRef: input.sourceRef } : {}),
          ...(opts?.sourceBotId ?? ctx.botId ? { sourceBotId: opts?.sourceBotId ?? ctx.botId } : {}),
          ...(ctx.groupId ? { sourceGroupId: ctx.groupId } : {}),
        },
      });
      if (created.proposal.status === "approved") {
        this.invalidateSearchCache();
        return {
          id: created.appliedEntry?.id ?? created.proposal.id,
          status: "written",
          outcome: "written",
          ...(created.appliedEntry?.uri ?? created.proposal.targetUri
            ? { uri: created.appliedEntry?.uri ?? created.proposal.targetUri }
            : {}),
          ...(created.appliedEntry ? { entry: created.appliedEntry } : {}),
          proposal: created.proposal,
          redactedSecretCount,
        };
      }
      return {
        id: created.proposal.id,
        status: "pending_approval",
        outcome: "pending_approval",
        proposal: created.proposal,
        redactedSecretCount,
      };
    }

    const id = `mem_${new Date().toISOString().slice(0, 10).replace(/-/g, "")}_${randomUUID().slice(0, 6)}`;
    const slug = `${sanitizeSlug(safeTitle, "note").slice(0, 36)}-${id.slice(-6)}`;
    const userNamespace = this.userWriteNamespace;
    const resolvedTarget = opts?.explicitScope
      ? {
          scope: opts.explicitScope,
          ...buildUriForExplicitScope(opts.explicitScope, ctx, input.kind, slug, userNamespace),
        }
      : resolveWriteTarget(ctx, input.kind, slug, userNamespace);
    const { scope, uri, tier } = resolvedTarget;

    // 1. 负反馈防复燃校验（仅拦截自动/工具写入，人工新增传 skipFingerprint=true 并清除旧指纹）
    if (!this.native && !opts?.skipFingerprint) {
      const matched = this.governanceStore.fingerprintMatcher.match({
        scope,
        projectId: ctx.projectId,
        groupId: ctx.groupId,
        botId: ctx.botId,
        title: safeTitle,
        content: safeContent,
      });
      if (matched) {
        this.onLog?.(`[memory-bridge] 命中负反馈防复燃指纹 (${matched.id})，已静默拦截: ${safeTitle}`);
        return {
          id: matched.id,
          status: "written",
          outcome: "suppressed",
          redactedSecretCount,
        };
      }
    } else if (!this.native) {
      await this.governanceStore.removeMatchingFingerprintForManualCreate({
        scope,
        projectId: ctx.projectId,
        groupId: ctx.groupId,
        botId: ctx.botId,
        title: safeTitle,
        content: safeContent,
      });
    }

    // 2. 轻量同域同路径规则冲突检测：命中冲突隔离进 conflicts.json，严禁直接入 active 注入 Prompt
    // 3. 非冲突同域语义相似度 >= 0.85 时自动更新合并旧条，防止重复碎片膨胀
    if (!this.native && !opts?.forceCreate) {
      const existingEntries = await this.governanceStore.listEntries();
      const conflict = detectMemoryConflict({
        candidates: existingEntries,
        scope,
        kind: input.kind,
        projectId: ctx.projectId,
        groupId: ctx.groupId,
        botId: ctx.botId,
        title: safeTitle,
        content: safeContent,
        relatedPaths: input.relatedPaths,
      });
      if (conflict) {
        const existingDisk = await this.governanceStore.readEntryBody(conflict.existingEntry.uri);
        const existingContent = existingDisk?.body ?? conflict.existingEntry.overview ?? conflict.existingEntry.abstract;
        const nowIso = new Date().toISOString();
        const conflictBase: MemoryConflict = {
          id: `conf_${randomUUID().replace(/-/g, "").slice(0, 8)}`,
          scope,
          ...(ctx.projectId ? { projectId: ctx.projectId } : {}),
          ...(ctx.groupId ? { groupId: ctx.groupId } : {}),
          ...(ctx.botId ? { botId: ctx.botId } : {}),
          existingEntryId: conflict.existingEntry.id,
          existingSnapshot: {
            id: conflict.existingEntry.id,
            uri: conflict.existingEntry.uri,
            version: conflict.existingEntry.version,
            title: conflict.existingEntry.title,
            content: existingContent,
            pinned: conflict.existingEntry.pinned,
            hitCount: conflict.existingEntry.hitCount,
            ...(conflict.existingEntry.sourceRef ? { sourceRef: conflict.existingEntry.sourceRef } : {}),
            updatedAt: conflict.existingEntry.updatedAt,
          },
          incomingDraft: {
            title: safeTitle,
            kind: input.kind,
            content: safeContent,
            relatedPaths: (input.relatedPaths ?? []).slice(0, 12),
            ...(input.sourceRef ? { sourceRef: input.sourceRef } : {}),
            ...(opts?.sourceBotId ?? ctx.botId ? { sourceBotId: opts?.sourceBotId ?? ctx.botId } : {}),
            createdAt: nowIso,
          },
          conflictReason: conflict.conflictReason,
          overlapPaths: conflict.overlapPaths,
          status: "open",
          createdAt: nowIso,
        };

        // 同版本重复投递先复用 open 记录，避免再次消耗裁决额度。
        const duplicate = await this.governanceStore.refreshOpenConflict(conflictBase);
        if (duplicate) {
          return { id:duplicate.id, status:"written", outcome:"conflict_detected", conflictId:duplicate.id, redactedSecretCount };
        }
        const requiresHumanAuditFromDistill = opts?.fromBatchDistill === true && conflict.existingEntry.pinned;
        const adjudication = requiresHumanAuditFromDistill
          ? { action: "manual" as const, decision: undefined }
          : await this.autoGovernor.adjudicateIncomingConflict({
              existingEntry: conflict.existingEntry,
              existingContent,
              incoming: {
                title: safeTitle,
                content: safeContent,
                relatedPaths: (input.relatedPaths ?? []).slice(0, 12),
              },
              projectId: ctx.projectId,
              hasReversal: conflict.hasReversal,
            });

        if (adjudication.action === "keep_both" && adjudication.decision) {
          await this.governanceStore.appendConflict({
            ...conflictBase,
            status: "resolved",
            resolution: "keep_both",
            autoResolved: true,
            autoDecision: adjudication.decision,
            resolvedAt: nowIso,
          });
        } else if (
          adjudication.action === "replace"
          && adjudication.decision
          && !conflict.existingEntry.pinned
        ) {
          const writeRes = await this.proposeInternal(ctx, input, {
            ...opts,
            forceCreate: true,
            skipFingerprint: true,
          });
          if (writeRes.entry) {
            const superseded = await this.governanceStore.writeEntry(
              {
                ...conflict.existingEntry,
                version: conflict.existingEntry.version + 1,
                status: "superseded",
                pinned: false,
                supersededById: writeRes.entry.id,
                purgeAt: new Date(Date.now() + TRASH_RETENTION_MS).toISOString(),
                updatedAt: nowIso,
              },
              existingContent, conflict.existingEntry.version,
            );
            if (this.canAccessRemoteUri(superseded.uri)) {
              await this.client
                .setTags({
                  uri: superseded.uri,
                  tags: buildMemoryTags(toFrontmatterMeta(superseded)),
                  mode: "replace",
                })
                .catch(() => undefined);
            }
          }
          await this.governanceStore.appendConflict({
            ...conflictBase,
            status: "resolved",
            resolution: "keep_new",
            autoResolved: true,
            autoDecision: adjudication.decision,
            resolvedAt: nowIso,
          });
          this.invalidateSearchCache();
          return writeRes;
        } else if (adjudication.action === "keep_existing" && adjudication.decision) {
          if (adjudication.decision.confidence >= 0.85) {
            await this.governanceStore.addRejectionFingerprint({
              scope,
              projectId: ctx.projectId,
              groupId: ctx.groupId,
              botId: ctx.botId,
              title: safeTitle,
              content: safeContent,
              reason: `自动事实裁决保留旧条（${conflictBase.id}）`,
            });
          }
          await this.governanceStore.appendConflict({
            ...conflictBase,
            status: "resolved",
            resolution: "keep_old",
            autoResolved: true,
            autoDecision: adjudication.decision,
            resolvedAt: nowIso,
          });
          await this.dreamStore.recordConflictBlocked().catch(() => undefined);
          return {
            id: conflictBase.id,
            status: "written",
            outcome: "suppressed",
            redactedSecretCount,
          };
        } else {
          const queued = await this.governanceStore.appendConflict({
            ...conflictBase,
            autoResolved: false,
            ...(adjudication.decision ? { autoDecision: adjudication.decision } : {}),
          });
          await this.dreamStore.recordConflictBlocked().catch(() => undefined);
          return {
            id: queued.id,
            status: "written",
            outcome: "conflict_detected",
            conflictId: queued.id,
            redactedSecretCount,
          };
        }
      }

      const writeDedup = await this.dreamConsolidator.evaluateWriteTimeDedup(
        {
          ctx,
          scope,
          kind: input.kind,
          title: safeTitle,
          content: safeContent,
          relatedPaths: input.relatedPaths,
          sourceCommit: input.sourceCommit,
          sourceRef: input.sourceRef,
        },
        existingEntries,
      );
      if (writeDedup.decision === "skip") {
        return {
          id: writeDedup.existingEntryId,
          status: "written",
          outcome: "suppressed",
          redactedSecretCount,
        };
      }
      if (writeDedup.decision === "merge_into") {
        return {
          id: writeDedup.entry.id,
          status: "written",
          outcome: "merged",
          uri: writeDedup.entry.uri,
          entry: writeDedup.entry,
          redactedSecretCount,
        };
      }
    }

    const nowIso = new Date().toISOString();
    const record: MemoryEntryIndexRecord = {
      id,
      uri,
      version: 1,
      title: safeTitle,
      scope,
      kind: input.kind,
      tier,
      status: "active",
      pinned: opts?.pinned === true,
      abstract: "",
      relatedPaths: (input.relatedPaths ?? []).slice(0, 12),
      ...(ctx.projectId ? { projectId: ctx.projectId } : {}),
      ...(ctx.botId ? { botId: ctx.botId } : {}),
      ...(ctx.groupId ? { groupId: ctx.groupId } : {}),
      ...(opts?.sourceBotId ?? ctx.botId ? { sourceBotId: opts?.sourceBotId ?? ctx.botId } : {}),
      ...(input.sourceCommit ? { sourceCommit: input.sourceCommit } : {}),
      ...(input.sourceRef ? { sourceRef: input.sourceRef } : {}),
      ...(opts?.legacySourceKey ? { legacySourceKey: opts.legacySourceKey } : {}),
      hitCount: 0,
      readCount: 0,
      createdAt: nowIso,
      updatedAt: nowIso,
    };

    if (revision !== this.connection.revision) throw new MemoryGovernanceError("配置已切换，请重试", "memory_config_changed", 409);
    if (this.native && !record.pinned) {
      if (!this.canAccessRemoteUri(uri)) throw new MemoryGovernanceError("OpenViking 暂不可用", "openviking_unavailable", 503);
      const meta = toFrontmatterMeta(record);
      try {
        await this.client.writeContent({ uri, content: formatMemoryMarkdownWithFrontmatter(meta, safeTitle, safeContent),
          mode: "replace", wait: false, tags: buildMemoryTags(meta), tagMode: "replace" });
      } catch {
        throw new MemoryGovernanceError("OpenViking 写入失败", "openviking_unavailable", 503);
      }
      this.invalidateSearchCache();
      return { id, uri, status: "written", outcome: "written", entry: { ...record, abstract: safeContent.slice(0, 240) }, redactedSecretCount };
    }
    let stored = await this.governanceStore.writeEntry(record, safeContent);
    this.invalidateSearchCache();

    if (revision === this.connection.revision && this.canAccessRemoteUri(uri)) {
      const disk = await this.governanceStore.readEntryBody(uri);
      if (revision !== this.connection.revision) return { id, uri, status: "written", outcome: "written", entry: stored, redactedSecretCount };
      await this.client
        .writeContent({
          uri,
          content: disk?.raw ?? safeContent,
          mode: "replace",
          wait: false,
          tags: buildMemoryTags(toFrontmatterMeta(stored)),
          tagMode: "replace",
        })
        .catch(async (err) => {
          this.onLog?.(
            `[memory-bridge] 写入 OpenViking 失败（已保留本地记录并标 syncPending）: ${
              err instanceof Error ? err.message : String(err)
            }`,
          );
          stored = await this.governanceStore.writeEntry({ ...stored, syncPending: true }, safeContent);
        });
    } else if (this.native && record.pinned) {
      stored = await this.governanceStore.writeEntry({ ...stored, syncPending: true }, safeContent);
    }

    if (!this.native && !opts?.forceCreate) {
      await this.dreamStore.recordWriteTimeEvent({
        merged: false,
        incrementalAdded: true,
      }).catch(() => undefined);
    }

    return {
      id,
      status: "written",
      outcome: "written",
      uri,
      entry: stored,
      redactedSecretCount,
    };
  }

  async getEntryTitle(uri: string): Promise<string | undefined> {
    const trimmed = uri.trim();
    if (!trimmed) return undefined;
    const entry = await this.governanceStore.getEntryByUri(trimmed);
    return entry?.title;
  }

  async propose(
    ctx: MemoryScopeContext,
    input: MemoryProposalInput,
  ): Promise<MemoryProposalResult> {
    const res = await this.proposeInternal(ctx, input);
    return {
      id: res.id,
      status: res.status,
      ...(res.uri ? { uri: res.uri } : {}),
    };
  }

  ovSessionSync: { syncedSessions: number; lastCommitAt?: string; lastCommitError?: string } = { syncedSessions: 0 };
  private readonly nativeBuffer = new NativeSessionBuffer(async (id, messages, revision) => {
      const stats = this.ovSessionSync;
      const valid = () => revision === this.getAuthRevision() && this.remoteReady() && this.native;
      if (!valid()) throw new Error("offline");
      let sessionId = id;
      try {
        sessionId = (await this.client.createSession(id))?.session_id || id;
      } catch (error) {
        if ((error as { status?: number })?.status !== 409) throw error;
      }
      if (!valid()) throw new Error("offline");
      await this.client.addSessionMessages(sessionId, messages);
      if (!valid()) throw new Error("offline");
      await this.client.commitSession(sessionId);
      stats.syncedSessions++;
      stats.lastCommitAt = new Date().toISOString();
      delete stats.lastCommitError;
      this.invalidateSearchCache();
  }, () => {
    this.ovSessionSync.lastCommitError = "会话同步失败，请检查 OpenViking 连接与模型配置";
  });

  get nativeBufferStatus() { return this.nativeBuffer.status; }

  private submitSession(key: string, ctx: MemoryScopeContext, turn: MemoryBatchTurnInput) {
    if (turn.speakerType === "system") return;
    const stats = this.ovSessionSync;
    if (!this.remoteReady()) {
      stats.lastCommitError = "会话暂未同步，请检查连接或稍后重试";
      return;
    }
    const id = createHash("sha256").update(JSON.stringify([ctx.projectId, ctx.groupId, ctx.botId, key])).digest("hex");
    const messages: Array<{ role: "user" | "assistant"; content: string }> = [];
    const add = (role: "user" | "assistant", raw?: string) => {
      const content = raw && redactMemorySecrets(raw).trim().slice(0, 8000);
      if (content && !isLowSignalMemoryText(content)) messages.push({ role, content });
    };
    if (turn.speakerType === "bot") add("user", turn.userPrompt);
    add(turn.speakerType === "bot" ? "assistant" : "user", turn.content);
    if (!messages.length) return;
    this.nativeBuffer.enqueue(id, key, this.getAuthRevision(), messages);
  }

  async flushNativeSession(key: string) {
    await this.nativeBuffer.flush(key);
  }

  recordTurnAsync(ctx: MemoryScopeContext, payload: TurnDigestPayload): void {
    void this.recordTurnWithResult(ctx, payload).catch((err) => {
      this.onLog?.(
        `[memory-bridge] 异步回合沉淀失败（已忽略）: ${
          err instanceof Error ? err.message : String(err)
        }`,
      );
    });
  }

  enqueueBatchTurn(input: {
    key: string;
    channel: "botgroup" | "session";
    ctx: MemoryScopeContext;
    turn: MemoryBatchTurnInput;
    flushImmediately?: boolean;
  }): void {
    if (this.native) {
      this.submitSession(input.key, input.ctx, input.turn);
      return;
    }
    this.batchBuffer.enqueue(input);
  }

  async flushBatchGroup(groupId: string): Promise<void> {
    await this.batchBuffer.flushKey(`group:${groupId}`);
  }

  async flushBatchBuffers(): Promise<void> {
    await Promise.all([this.nativeBuffer.flush(), this.batchBuffer.flushAll()]);
  }

  private async distillAndStoreBucket(bucket: {
    key: string;
    channel: "botgroup" | "session";
    ctx: MemoryScopeContext;
    turns: BatchDistillTurn[];
  }): Promise<void> {
    const worker = this.batchBuffer;
    if (this.native) return;
    const policy = await this.policyFlagsStore.resolvePolicy(bucket.ctx.projectId);
    const useTargetedDistill = policy.mode === "active" && policy.targetedDistillContext;
    const effectiveTurns = useTargetedDistill
      ? filterBatchDistillTurns(bucket.turns)
      : bucket.turns;
    if (useTargetedDistill && effectiveTurns.length === 0) {
      this.onLog?.(
        `[memory-bridge] 聚批预过滤全部低信号/重复回合，零模型消耗跳过（${bucket.key}）`,
      );
      return;
    }

    const settings = await this.getDistillSettings?.().catch(() => undefined);
    const modelTarget = resolveDistillModelTarget(this.providers, settings);
    if (!modelTarget) {
      this.onLog?.(
        `[memory-bridge] 未配置可用蒸馏模型，降级跳过本批（${bucket.key}，共 ${effectiveTurns.length} 条，绝不回退原文直灌）`,
      );
      return;
    }

    await this.governanceStore.ensureLoaded();
    const prefixes = allowedUriPrefixesForScope(bucket.ctx, undefined, { userNamespace: this.userNamespace });
    let existingSummaries: string[];
    if (useTargetedDistill) {
      const scopedActive = await this.governanceStore.listScopedActiveEntries(bucket.ctx, prefixes);
      existingSummaries = selectRelevantExistingSummaries(
        scopedActive.filter((e) => !isNoisyRecallUri(e.uri)),
        effectiveTurns,
        5,
      );
    } else {
      const allEntries = await this.governanceStore.listEntries();
      existingSummaries = allEntries
        .filter((e) => e.status === "active" && prefixes.some((p) => e.uri.startsWith(p)))
        .sort((a, b) => b.updatedAt.localeCompare(a.updatedAt))
        .slice(0, 30)
        .map((e) => `${e.title}：${e.abstract.slice(0, 140)}`);
    }

    if (this.native || worker !== this.batchBuffer) return;
    const result = await distillConversationBatch({
      turns: effectiveTurns,
      modelTarget,
      existingSummaries,
      fetchImpl: this.fetchImpl,
      timeoutMs: this.distillTimeoutMs,
      onUsage: this.onDistillUsage,
    });
    if (result.usedLlm) {
      this.usageStatsStore.record({
        distillCalls: 1,
        ...(result.ok && result.items.length > 0 ? { distillItems: result.items.length } : {}),
      });
    }

    if (!result.ok) {
      this.onLog?.(
        `[memory-bridge] 聚批语义蒸馏异常降级跳过（${bucket.key}，原因: ${result.reason ?? "unknown"}，绝不回退原文直灌）`,
      );
      return;
    }

    if (result.items.length === 0) return;

    const latestCommit = [...effectiveTurns].reverse().find((t) => t.sourceCommit)?.sourceCommit;
    const latestRef = [...effectiveTurns].reverse().find((t) => t.sourceRef)?.sourceRef;

    for (const item of result.items) {
      if (this.native || worker !== this.batchBuffer) return;
      await this.proposeInternal(
        bucket.ctx,
        {
          kind: item.kind,
          title: item.title,
          content: item.content,
          ...(item.relatedPaths.length > 0 ? { relatedPaths: item.relatedPaths } : {}),
          ...(latestCommit ? { sourceCommit: latestCommit } : {}),
          ...(latestRef ? { sourceRef: latestRef } : {}),
        },
        ...(useTargetedDistill ? [{ fromBatchDistill: true }] : []),
      ).catch((err) => {
        this.onLog?.(
          `[memory-bridge] 蒸馏条目落库失败（已跳过: ${item.title}）: ${
            err instanceof Error ? err.message : String(err)
          }`,
        );
      });
    }
  }

  /**
   * 沉淀回合经验并返回轻交互事件载荷（供 BOT 群 / 单聊挂载 MessageFooter 折叠胶囊）：
   * - batch_distill 模式：仅第一层显式纠错（user_correction）实时提炼落库；其余回合进入聚批缓冲异步蒸馏，绝不原文直灌；
   * - legacy_turn 模式：保持兼容旧链路直到切换拍板完成。
   */
  async recordTurnWithResult(
    ctx: MemoryScopeContext,
    payload: TurnDigestPayload,
    eventMeta?: { turnId?: string; channel?: "botgroup" | "session"; groupId?: string; sessionId?: string },
  ): Promise<MemoryTurnCapturedEvent | null> {
    if (this.native) {
      this.submitSession(payload.sessionKey || eventMeta?.sessionId || eventMeta?.groupId || ctx.groupId || ctx.botId || randomUUID(),
        ctx, { speakerType: "bot", speakerName: payload.botName ?? "", userPrompt: payload.userPrompt, content: payload.summary });
      return null;
    }
    const redacted = redactWithSecretCount(payload.summary);
    const cleanSummary = redacted.text.trim();
    if (cleanSummary.length < 16 || isLowSignalMemoryText(cleanSummary)) return null;
    if (redacted.meaningfulChars < 8) return null;

    if (this.turnCaptureMode === "batch_distill") {
      if (payload.sourceType === "user_correction") {
        // 第一层：明确纠错口令实时落库为 pitfall（不写入流水模板前缀）
        const cleanPrompt = payload.userPrompt ? redactMemorySecrets(payload.userPrompt).replace(/\s+/g, " ").trim() : "";
        const correctionTitle = cleanPrompt.slice(0, 48) || "管理员纠错避坑";
        const relatedPaths = payload.relatedPaths ?? payload.changedFiles;
        try {
          const res = await this.proposeInternal(ctx, {
            kind: "pitfall",
            title: correctionTitle,
            content: cleanSummary.slice(0, 600),
            ...(relatedPaths && relatedPaths.length > 0 ? { relatedPaths } : {}),
            ...(payload.sourceCommit ? { sourceCommit: payload.sourceCommit } : {}),
            ...(payload.sourceRef ? { sourceRef: payload.sourceRef } : {}),
          });
          return this.buildCapturedEvent(ctx, payload, res, eventMeta);
        } catch {
          return null;
        }
      }

      const channel = eventMeta?.channel ?? (ctx.groupId ? "botgroup" : "session");
      const bufferKey = channel === "botgroup" && (eventMeta?.groupId ?? ctx.groupId)
        ? `group:${eventMeta?.groupId ?? ctx.groupId}`
        : `session:${payload.sessionKey || ctx.botId || "default"}`;
      const flushImmediately =
        (channel === "botgroup" && Boolean(payload.userPrompt && isAdminDecisionOrCorrectionText(payload.userPrompt)))
        || Boolean(payload.userPrompt && isExplicitRuleCommandText(payload.userPrompt));
      this.batchBuffer.enqueue({
        key: bufferKey,
        channel,
        ctx,
        flushImmediately,
        turn: {
          speakerType: "bot",
          speakerName: payload.botName || ctx.botId || "成员",
          ...(ctx.botId ? { botId: ctx.botId } : {}),
          ...(payload.userPrompt ? { userPrompt: payload.userPrompt } : {}),
          content: cleanSummary,
          ...(payload.changedFiles ? { changedFiles: payload.changedFiles } : {}),
          ...(payload.relatedPaths ? { relatedPaths: payload.relatedPaths } : {}),
          ...(payload.sourceCommit ? { sourceCommit: payload.sourceCommit } : {}),
          ...(payload.sourceRef ? { sourceRef: payload.sourceRef } : {}),
        },
      });
      return null;
    }

    const titleBase = payload.userPrompt
      ? redactMemorySecrets(payload.userPrompt).replace(/\s+/g, " ").trim().slice(0, 48)
      : `${payload.botName || ctx.botId || "协作"}经验沉淀`;
    const bodyLines = [
      payload.userPrompt ? `**触发任务**：${redactMemorySecrets(payload.userPrompt).slice(0, 400)}` : "",
      `**结论摘要**：${cleanSummary.slice(0, 1_800)}`,
      payload.changedFiles && payload.changedFiles.length > 0
        ? `**涉及改动**：${payload.changedFiles.slice(0, 12).join(", ")}`
        : "",
    ].filter(Boolean);

    const relatedPaths = payload.relatedPaths ?? payload.changedFiles;
    try {
      const res = await this.proposeInternal(ctx, {
        kind: payload.sourceType === "user_correction" ? "pitfall" : "experience",
        title: titleBase || "任务经验沉淀",
        content: bodyLines.join("\n\n"),
        ...(relatedPaths && relatedPaths.length > 0 ? { relatedPaths } : {}),
        ...(payload.sourceCommit ? { sourceCommit: payload.sourceCommit } : {}),
        ...(payload.sourceRef ? { sourceRef: payload.sourceRef } : {}),
      });
      return this.buildCapturedEvent(ctx, payload, res, eventMeta);
    } catch {
      return null;
    }
  }

  private buildCapturedEvent(
    ctx: MemoryScopeContext,
    payload: TurnDigestPayload,
    res: {
      outcome: "written" | "merged" | "pending_approval" | "suppressed" | "conflict_detected";
      entry?: MemoryEntryIndexRecord;
      proposal?: ConstitutionProposal;
      redactedSecretCount: number;
    },
    eventMeta?: { turnId?: string; channel?: "botgroup" | "session"; groupId?: string; sessionId?: string },
  ): MemoryTurnCapturedEvent | null {
    const capturedEntries: MemoryTurnCapturedEvent["capturedEntries"] = [];
    const pendingProposals: MemoryTurnCapturedEvent["pendingProposals"] = [];
    if ((res.outcome === "written" || res.outcome === "merged") && res.entry) {
      capturedEntries.push({
        id: res.entry.id,
        uri: res.entry.uri,
        version: res.entry.version,
        title: res.entry.title,
        scope: res.entry.scope,
        abstract: res.entry.abstract,
        relatedPathsCount: res.entry.relatedPaths.length,
        pinned: res.entry.pinned,
      });
    } else if (res.outcome === "pending_approval" && res.proposal) {
      pendingProposals.push({
        id: res.proposal.id,
        targetType: res.proposal.targetType,
        title: res.proposal.title,
      });
    }

    if (capturedEntries.length === 0 && pendingProposals.length === 0) {
      return null;
    }

    return {
      eventType: "memory.turn_captured",
      turnId: eventMeta?.turnId || payload.sourceRef || `turn_${randomUUID().slice(0, 8)}`,
      channel: eventMeta?.channel ?? (ctx.groupId ? "botgroup" : "session"),
      ...(eventMeta?.groupId ?? ctx.groupId ? { groupId: eventMeta?.groupId ?? ctx.groupId } : {}),
      ...(eventMeta?.sessionId ? { sessionId: eventMeta.sessionId } : {}),
      ...(ctx.botId ? { botId: ctx.botId } : {}),
      capturedEntries,
      pendingProposals,
      redactedSecretCount: res.redactedSecretCount,
      undoWindowSec: 8,
      at: new Date().toISOString(),
    };
  }

  syncRepoMapAsync(
    canonicalRepoRoot: string,
    reason: "startup" | "git_change" | "manual",
  ): void {
    this.repoMapSync.scheduleSync(canonicalRepoRoot, reason);
  }

  async listPendingProposals(): Promise<PendingConstitutionProposal[]> {
    const all = await this.governanceStore.listProposals();
    return all
      .filter((p) => p.status === "pending_approval")
      .map((p) => ({
        id: p.id,
        title: p.title,
        kind: p.kind,
        content: p.diff.afterText,
        scopeContext: p.scopeContext,
        ...(p.evidence.relatedPaths ? { relatedPaths: p.evidence.relatedPaths } : {}),
        ...(p.evidence.sourceRef ? { sourceRef: p.evidence.sourceRef } : {}),
        status: "pending_approval" as const,
        createdAt: p.createdAt,
      }));
  }
}

export function buildUriForExplicitScope(
  scope: MemoryScope,
  ctx: { projectId?: string; botId?: string; groupId?: string },
  kind: MemoryProposalInput["kind"],
  slug: string,
  userNamespace?: string,
): { uri: string; tier: "L1_CACHE" | "L2_EXPERIENCE" } {
  if (scope === "project") {
    const category = kind === "digest" ? "digests" : kind === "pitfall" ? "pitfalls" : "decisions";
    return {
      uri: buildProjectEntryUri(ctx.projectId!, category, slug),
      tier: kind === "digest" ? "L1_CACHE" : "L2_EXPERIENCE",
    };
  }
  if (scope === "group") {
    return {
      uri: buildGroupEntryUri(ctx.groupId!, slug),
      tier: "L2_EXPERIENCE",
    };
  }
  if (scope === "bot_project") {
    const category = kind === "rule" ? "rules" : "experiences";
    return {
      uri: buildBotProjectEntryUri(ctx.botId!, ctx.projectId!, category, slug),
      tier: "L2_EXPERIENCE",
    };
  }
  if (scope === "bot_global") {
    return {
      uri: buildBotGlobalRuleUri(ctx.botId!, slug),
      tier: "L2_EXPERIENCE",
    };
  }
  return {
    uri: buildUserPreferenceUri(slug, userNamespace),
    tier: "L2_EXPERIENCE",
  };
}

export function resolveWriteTarget(
  ctx: MemoryScopeContext,
  kind: MemoryProposalInput["kind"],
  slug: string,
  userNamespace?: string,
): { scope: MemoryScope; uri: string; tier: "L1_CACHE" | "L2_EXPERIENCE" } {
  if (kind === "preference") {
    return {
      scope: "user",
      uri: buildUserPreferenceUri(slug, userNamespace),
      tier: "L2_EXPERIENCE",
    };
  }
  if (kind === "convention" && ctx.groupId) {
    return {
      scope: "group",
      uri: buildGroupEntryUri(ctx.groupId, slug),
      tier: "L2_EXPERIENCE",
    };
  }
  if ((kind === "digest" || kind === "decision" || kind === "pitfall") && ctx.projectId) {
    const category = kind === "digest" ? "digests" : kind === "decision" ? "decisions" : "pitfalls";
    return {
      scope: "project",
      uri: buildProjectEntryUri(ctx.projectId, category, slug),
      tier: kind === "digest" ? "L1_CACHE" : "L2_EXPERIENCE",
    };
  }
  if (ctx.botId && ctx.projectId) {
    const category = kind === "rule" ? "rules" : "experiences";
    return {
      scope: "bot_project",
      uri: buildBotProjectEntryUri(ctx.botId, ctx.projectId, category, slug),
      tier: "L2_EXPERIENCE",
    };
  }
  if (ctx.botId) {
    return {
      scope: "bot_global",
      uri: buildBotGlobalRuleUri(ctx.botId, slug),
      tier: "L2_EXPERIENCE",
    };
  }
  if (ctx.projectId) {
    return {
      scope: "project",
      uri: buildProjectEntryUri(ctx.projectId, "decisions", slug),
      tier: "L2_EXPERIENCE",
    };
  }
  return {
    scope: "user",
    uri: buildUserPreferenceUri(slug, userNamespace),
    tier: "L2_EXPERIENCE",
  };
}
