import { getCachedEntrySearchView } from "./local-search-view.js";
import { commitConflict, sameDraft } from "./memory-conflict-queue.js";
import { MemoryGovernanceError } from "./memory-governance-types.js";
import { randomBytes, randomUUID } from "node:crypto";
import fs from "node:fs/promises";
import path from "node:path";
import {
  formatMemoryMarkdownWithFrontmatter,
  inferScopeFromUri,
  normalizeVikingUri,
  parseMemoryFrontmatter,
  type ConfirmMemoryDeliveryInput,
  type ConfirmMemoryDeliveryResult,
  type MemoryFrontmatterMeta,
  type MemoryProposalKind,
  type MemoryScope,
  type MemoryScopeContext,
  type MemoryStatus,
} from "./memory-bridge-types.js";
import { RejectionFingerprintMatcher, sha256Hex } from "./memory-fingerprint.js";
import type {
  ApprovalRollbackSnapshot,
  ConstitutionProposal,
  MemoryConflict,
  MemoryEntryIndexRecord,
  MemoryEntrySummary,
  RejectionFingerprint,
} from "./memory-governance-types.js";

const GOVERNANCE_INDEX_FILE = "governance-index.json";
const PROPOSALS_FILE = "pending-proposals.json";
const CONFLICTS_FILE = "conflicts.json";
const FINGERPRINTS_FILE = "rejection-fingerprints.json";
const SNAPSHOTS_DIR = "approval-snapshots";
const DELIVERY_CONFIRMATIONS_FILE = "delivery-confirmations.json";

const MAX_PROPOSALS = 500;
const MAX_CONFLICTS = 200;
const MAX_DELIVERY_CONFIRMATIONS_MEM = 5_000;
const MAX_DELIVERY_CONFIRMATIONS_DISK = 2_000;
export const TRASH_RETENTION_MS = 30 * 24 * 60 * 60 * 1_000;
export const APPROVAL_ROLLBACK_TTL_MS = 10 * 60 * 1_000;

/** 非代码实现类记忆（偏好/经验/约定）不因普通代码改动标 stale，仅在关联文件被删等强变化时由自治器处理。 */
export const STALE_EXEMPT_KINDS = new Set<MemoryProposalKind>(["preference", "experience", "convention"]);

function normalizeRepoRelPath(raw: string): string {
  return raw
    .replace(/\\/g, "/")
    .trim()
    .replace(/^\.\//, "")
    .replace(/\/+$/, "");
}

/** 判断路径是否属于范围过宽的浅层目录（深度 <= 2 且无文件后缀，如 apps/mobile、services/gateway）。 */
export function isShallowDirectoryPath(rawPath: string): boolean {
  const rel = normalizeRepoRelPath(rawPath);
  if (!rel || rel === ".") return true;
  const segments = rel.split("/").filter(Boolean);
  if (segments.length > 2) return false;
  const last = segments[segments.length - 1] ?? "";
  return !/\.[a-zA-Z0-9]{1,10}$/.test(last);
}

/** 判断路径是否属于纯测试文件，避免单测增补连坐无关记忆标 stale。 */
export function isPureTestFilePath(rawPath: string): boolean {
  const rel = normalizeRepoRelPath(rawPath);
  if (!rel) return false;
  return /(?:^|\/)(?:__tests__|tests?)\/|(?:\.test|\.spec|_test)\.[a-zA-Z0-9]{1,10}$/i.test(rel);
}

function isRelatedPathImpacted(relatedPath: string, changedNormalized: string[]): boolean {
  const rel = normalizeRepoRelPath(relatedPath);
  if (!rel || rel === ".") return false;
  if (isShallowDirectoryPath(rel)) return false;
  return changedNormalized.some(
    (changed) => changed === rel || changed.startsWith(`${rel}/`),
  );
}

interface GovernanceIndexFile {
  version: 1;
  updatedAt: string;
  entries: MemoryEntryIndexRecord[];
}

export function summarizeText(raw: string, maxChars: number): string {
  const cleaned = raw.replace(/\s+/g, " ").trim();
  if (!cleaned) return "";
  const chars = [...cleaned];
  if (chars.length <= maxChars) return cleaned;
  return `${chars.slice(0, Math.max(1, maxChars - 1)).join("")}…`;
}

export function inferKindFromUri(uri: string, explicit?: MemoryProposalKind): MemoryProposalKind {
  if (explicit) return explicit;
  if (uri.includes("/digests/")) return "digest";
  if (uri.includes("/pitfalls/")) return "pitfall";
  if (uri.includes("/decisions/")) return "decision";
  if (uri.includes("/conventions/")) return "convention";
  if (uri.includes("/rules/")) return "rule";
  if (uri.includes("/preferences/")) return "preference";
  return "experience";
}

function safeRelativeFromUri(uri: string): string {
  const normalized = normalizeVikingUri(uri);
  const withoutScheme = normalized.slice("viking://".length);
  const parts = withoutScheme.split("/").filter(Boolean);
  if (parts.length === 0 || parts.some((p) => p === "." || p === "..")) {
    throw new Error("memory_uri_invalid");
  }
  return path.join(...parts);
}

async function atomicWriteFile(filePath: string, content: string): Promise<void> {
  await fs.mkdir(path.dirname(filePath), { recursive: true, mode: 0o700 });
  const tmpPath = `${filePath}.${process.pid}.${randomBytes(6).toString("hex")}.tmp`;
  await fs.writeFile(tmpPath, content, { encoding: "utf8", mode: 0o600 });
  await fs.chmod(tmpPath, 0o600).catch(() => undefined);
  await fs.rename(tmpPath, filePath);
  await fs.chmod(filePath, 0o600).catch(() => undefined);
}

async function readJsonSafe<T>(filePath: string): Promise<T | undefined> {
  try {
    const raw = await fs.readFile(filePath, "utf8");
    return JSON.parse(raw) as T;
  } catch (error) {
    if ((error as NodeJS.ErrnoException)?.code === "ENOENT") return undefined;
    return undefined;
  }
}

async function listMarkdownFiles(rootDir: string, maxFiles = 5_000): Promise<string[]> {
  const results: string[] = [];
  const walk = async (dir: string): Promise<void> => {
    if (results.length >= maxFiles) return;
    let items;
    try {
      items = await fs.readdir(dir, { withFileTypes: true });
    } catch {
      return;
    }
    for (const item of items) {
      if (results.length >= maxFiles) return;
      if (item.isSymbolicLink()) continue;
      const full = path.join(dir, item.name);
      if (item.isDirectory()) {
        await walk(full);
      } else if (item.isFile() && item.name.endsWith(".md")) {
        results.push(full);
      }
    }
  };
  await walk(rootDir);
  return results;
}

export function toEntrySummary(record: MemoryEntryIndexRecord): MemoryEntrySummary {
  const { overview: _overview, ...summary } = record;
  return {
    ...summary,
    readCount: typeof summary.readCount === "number" && Number.isFinite(summary.readCount) && summary.readCount >= 0
      ? Math.trunc(summary.readCount)
      : 0,
  };
}

export function toFrontmatterMeta(record: MemoryEntryIndexRecord): MemoryFrontmatterMeta {
  return {
    id: record.id,
    version: record.version,
    kind: record.kind,
    scope: record.scope,
    tier: record.tier,
    status: record.status,
    ...(record.pinned ? { pinned: true } : {}),
    ...(record.applicability ? { applicability: record.applicability } : {}),
    ...(record.compactAbstract ? { compactAbstract: record.compactAbstract } : {}),
    ...(record.compactAbstractSourceHash ? { compactAbstractSourceHash: record.compactAbstractSourceHash } : {}),
    ...(record.projectId ? { projectId: record.projectId } : {}),
    ...(record.botId ? { botId: record.botId } : {}),
    ...(record.groupId ? { groupId: record.groupId } : {}),
    ...(record.sourceBotId ? { sourceBotId: record.sourceBotId } : {}),
    ...(record.sourceCommit ? { sourceCommit: record.sourceCommit } : {}),
    ...(record.relatedPaths.length > 0 ? { relatedPaths: record.relatedPaths } : {}),
    ...(record.staleChangedFiles && record.staleChangedFiles.length > 0
      ? { staleChangedFiles: record.staleChangedFiles }
      : {}),
    ...(record.sourceRef ? { sourceRef: record.sourceRef } : {}),
    hitCount: record.hitCount,
    ...(record.lastHitAt ? { lastHitAt: record.lastHitAt } : {}),
    ...(record.injectedCount !== undefined ? { injectedCount: record.injectedCount } : {}),
    ...(record.lastInjectedAt ? { lastInjectedAt: record.lastInjectedAt } : {}),
    readCount: record.readCount ?? 0,
    ...(record.lastReadAt ? { lastReadAt: record.lastReadAt } : {}),
    createdAt: record.createdAt,
    updatedAt: record.updatedAt,
    ...(record.forgottenAt ? { forgottenAt: record.forgottenAt } : {}),
    ...(record.purgeAt ? { purgeAt: record.purgeAt } : {}),
    ...(record.supersededById ? { supersededById: record.supersededById } : {}),
    ...(record.promotedToUri ? { promotedToUri: record.promotedToUri } : {}),
    ...(record.legacySourceKey ? { legacySourceKey: record.legacySourceKey } : {}),
    ...(record.staleVerifiedCommit ? { staleVerifiedCommit: record.staleVerifiedCommit } : {}),
    ...(record.staleVerifiedAt ? { staleVerifiedAt: record.staleVerifiedAt } : {}),
    ...(record.staleReason ? { staleReason: record.staleReason } : {}),
  };
}

/**
 * 记忆共治权威索引与本地持久化存储：
 * - 维护内存常驻双键索引（id / uri），所有写操作原子写盘且文件权限 0600；
 * - 索引损坏或缺失时自动从 entries/*.md 懒重建；
 * - 统一管理 pending-proposals、conflicts、rejection-fingerprints 与 10 分钟 L3 审批快照。
 */
export class MemoryGovernanceStore {
  readonly cacheRootDir: string;
  readonly entriesRootDir: string;
  readonly indexFilePath: string;
  readonly proposalsFilePath: string;
  readonly conflictsFilePath: string;
  readonly fingerprintsFilePath: string;
  readonly snapshotsDir: string;
  readonly deliveryConfirmationsFilePath: string;
  readonly fingerprintMatcher = new RejectionFingerprintMatcher();

  private loaded = false;
  private loadingPromise?: Promise<void>;
  private readonly byId = new Map<string, MemoryEntryIndexRecord>();
  private readonly byUri = new Map<string, MemoryEntryIndexRecord>();
  private governanceRevision = 1;
  private bucketsDirty = true;
  private readonly activeByProject = new Map<string, MemoryEntryIndexRecord[]>();
  private readonly activeByGroup = new Map<string, MemoryEntryIndexRecord[]>();
  private readonly activeByBotGlobal = new Map<string, MemoryEntryIndexRecord[]>();
  private activeUserEntries: MemoryEntryIndexRecord[] = [];
  private proposals: ConstitutionProposal[] = [];
  private conflicts: MemoryConflict[] = [];
  private readonly confirmedDeliveryKeySet = new Set<string>();
  private confirmedDeliveryKeyQueue: string[] = [];
  private hitFlushTimer?: ReturnType<typeof setTimeout>;
  private indexDirty = false;
  private writeChain: Promise<void> = Promise.resolve();

  constructor(dataDir: string) {
    this.cacheRootDir = path.join(dataDir, "memory-cache");
    this.entriesRootDir = path.join(this.cacheRootDir, "entries");
    this.indexFilePath = path.join(this.cacheRootDir, GOVERNANCE_INDEX_FILE);
    this.proposalsFilePath = path.join(this.cacheRootDir, PROPOSALS_FILE);
    this.conflictsFilePath = path.join(this.cacheRootDir, CONFLICTS_FILE);
    this.fingerprintsFilePath = path.join(this.cacheRootDir, FINGERPRINTS_FILE);
    this.snapshotsDir = path.join(this.cacheRootDir, SNAPSHOTS_DIR);
    this.deliveryConfirmationsFilePath = path.join(this.cacheRootDir, DELIVERY_CONFIRMATIONS_FILE);
  }

  dispose(): void {
    if (this.hitFlushTimer) {
      clearTimeout(this.hitFlushTimer);
      this.hitFlushTimer = undefined;
    }
  }

  private enqueueWrite<T>(fn: () => Promise<T>): Promise<T> {
    const run = this.writeChain.catch(() => undefined).then(fn);
    this.writeChain = run.then(() => undefined, () => undefined);
    return run;
  }

  async ensureLoaded(): Promise<void> {
    if (this.loaded) return;
    if (!this.loadingPromise) {
      this.loadingPromise = this.loadInternal().finally(() => {
        this.loadingPromise = undefined;
      });
    }
    await this.loadingPromise;
  }

  private async loadInternal(): Promise<void> {
    await fs.mkdir(this.cacheRootDir, { recursive: true, mode: 0o700 });
    const [indexDoc, rawProposals, rawConflicts, rawFingerprints, rawConfirmations] = await Promise.all([
      readJsonSafe<GovernanceIndexFile>(this.indexFilePath),
      readJsonSafe<unknown[]>(this.proposalsFilePath),
      readJsonSafe<MemoryConflict[]>(this.conflictsFilePath),
      readJsonSafe<RejectionFingerprint[]>(this.fingerprintsFilePath),
      readJsonSafe<{ keys?: string[] }>(this.deliveryConfirmationsFilePath),
    ]);

    this.byId.clear();
    this.byUri.clear();
    if (indexDoc && Array.isArray(indexDoc.entries)) {
      for (const item of indexDoc.entries) {
        if (!item || typeof item.id !== "string" || typeof item.uri !== "string") continue;
        const normalizedRecord: MemoryEntryIndexRecord = {
          ...item,
          hitCount: typeof item.hitCount === "number" && Number.isFinite(item.hitCount) && item.hitCount >= 0
            ? Math.trunc(item.hitCount)
            : 0,
          ...(typeof item.injectedCount === "number" && Number.isFinite(item.injectedCount) && item.injectedCount >= 0
            ? { injectedCount: Math.trunc(item.injectedCount) }
            : {}),
          readCount: typeof item.readCount === "number" && Number.isFinite(item.readCount) && item.readCount >= 0
            ? Math.trunc(item.readCount)
            : 0,
        };
        this.byId.set(normalizedRecord.id, normalizedRecord);
        this.byUri.set(normalizedRecord.uri, normalizedRecord);
      }
    } else {
      await this.rebuildIndexFromEntriesDir();
    }

    // 同时吸收 entries/ 中尚未入索引的文件（例如 Phase 1A 写入或外部修复文件）
    await this.reconcileMissingEntriesFromDisk();

    this.proposals = Array.isArray(rawProposals)
      ? rawProposals.map((item) => normalizeStoredProposal(item)).filter((x): x is ConstitutionProposal => Boolean(x))
      : [];
    this.conflicts = Array.isArray(rawConflicts) ? rawConflicts.slice(-MAX_CONFLICTS) : [];
    this.fingerprintMatcher.replaceAll(Array.isArray(rawFingerprints) ? rawFingerprints : []);
    this.confirmedDeliveryKeySet.clear();
    this.confirmedDeliveryKeyQueue = [];
    if (rawConfirmations && Array.isArray(rawConfirmations.keys)) {
      for (const key of rawConfirmations.keys.slice(-MAX_DELIVERY_CONFIRMATIONS_MEM)) {
        if (typeof key === "string" && key && !this.confirmedDeliveryKeySet.has(key)) {
          this.confirmedDeliveryKeySet.add(key);
          this.confirmedDeliveryKeyQueue.push(key);
        }
      }
    }

    this.loaded = true;
    this.bucketsDirty = true;
    await this.cleanupExpiredSnapshots().catch(() => undefined);
  }

  getRevision(): number {
    return this.governanceRevision;
  }

  private bumpGovernanceRevision(): void {
    this.governanceRevision += 1;
    this.bucketsDirty = true;
  }

  private ensureActiveBuckets(): void {
    if (!this.bucketsDirty) return;
    this.activeByProject.clear();
    this.activeByGroup.clear();
    this.activeByBotGlobal.clear();
    this.activeUserEntries = [];

    for (const entry of this.byId.values()) {
      if (entry.status !== "active") continue;
      if (entry.scope === "project" || entry.scope === "bot_project") {
        const key = entry.projectId ?? "";
        const list = this.activeByProject.get(key) ?? [];
        list.push(entry);
        this.activeByProject.set(key, list);
      } else if (entry.scope === "group") {
        const key = entry.groupId ?? "";
        const list = this.activeByGroup.get(key) ?? [];
        list.push(entry);
        this.activeByGroup.set(key, list);
      } else if (entry.scope === "bot_global") {
        const key = entry.botId ?? "";
        const list = this.activeByBotGlobal.get(key) ?? [];
        list.push(entry);
        this.activeByBotGlobal.set(key, list);
      } else if (entry.scope === "user") {
        this.activeUserEntries.push(entry);
      }
    }
    this.bucketsDirty = false;
  }

  /** 按授权作用域桶读取活跃条目，避免每次组装遍历全库所有项目索引。 */
  async listScopedActiveEntries(
    ctx: MemoryScopeContext,
    prefixes: readonly string[],
  ): Promise<MemoryEntryIndexRecord[]> {
    await this.ensureLoaded();
    this.ensureActiveBuckets();
    if (prefixes.length === 0) return [];

    // byId 按互斥的 scope 分桶，每条记录只属于一个桶。先核验授权前缀，再准备只读检索视图。
    const out: MemoryEntryIndexRecord[] = [];
    const append = (bucket?: MemoryEntryIndexRecord[]) => {
      if (!bucket) return;
      for (const entry of bucket) {
        for (const prefix of prefixes) {
          if (!entry.uri.startsWith(prefix)) continue;
          getCachedEntrySearchView(entry);
          out.push(entry);
          break;
        }
      }
    };
    if (ctx.projectId) append(this.activeByProject.get(ctx.projectId));
    if (ctx.groupId) append(this.activeByGroup.get(ctx.groupId));
    if (ctx.botId) append(this.activeByBotGlobal.get(ctx.botId));
    append(this.activeUserEntries);
    return out;
  }

  private async rebuildIndexFromEntriesDir(): Promise<void> {
    const files = await listMarkdownFiles(this.entriesRootDir);
    const base = path.resolve(this.entriesRootDir);
    for (const fullPath of files) {
      const record = await this.parseDiskEntryRecord(base, fullPath);
      if (!record) continue;
      this.byId.set(record.id, record);
      this.byUri.set(record.uri, record);
    }
    if (this.byId.size > 0) {
      await this.persistIndexNow();
    }
  }

  private async reconcileMissingEntriesFromDisk(): Promise<void> {
    const files = await listMarkdownFiles(this.entriesRootDir);
    const base = path.resolve(this.entriesRootDir);
    let changed = false;
    for (const fullPath of files) {
      const rel = path.relative(base, fullPath).split(path.sep).join("/");
      const uri = `viking://${rel}`;
      if (this.byUri.has(uri)) continue;
      const record = await this.parseDiskEntryRecord(base, fullPath);
      if (!record) continue;
      this.byId.set(record.id, record);
      this.byUri.set(record.uri, record);
      changed = true;
    }
    if (changed) {
      await this.persistIndexNow();
    }
  }

  private async parseDiskEntryRecord(
    baseEntriesDir: string,
    fullPath: string,
  ): Promise<MemoryEntryIndexRecord | undefined> {
    let raw: string;
    try {
      raw = await fs.readFile(fullPath, "utf8");
    } catch {
      return undefined;
    }
    const rel = path.relative(baseEntriesDir, fullPath).split(path.sep).join("/");
    const uri = `viking://${rel}`;
    const parsed = parseMemoryFrontmatter(raw);
    const id = parsed.meta.id || `mem_${sha256Hex(uri).slice(0, 12)}`;
    const scope = parsed.meta.scope ?? inferScopeFromUri(uri);
    const kind = inferKindFromUri(uri, parsed.meta.kind);
    const nowIso = new Date().toISOString();
    const updatedAt = parsed.meta.updatedAt || nowIso;

    return {
      id,
      uri,
      version: parsed.meta.version ?? 1,
      title: parsed.title || path.basename(fullPath, ".md"),
      scope,
      kind,
      tier: parsed.meta.tier ?? (kind === "digest" ? "L1_CACHE" : "L2_EXPERIENCE"),
      status: (parsed.meta.status ?? "active") as MemoryStatus,
      pinned: Boolean(parsed.meta.pinned),
      ...(parsed.meta.applicability ? { applicability: parsed.meta.applicability } : {}),
      ...(parsed.meta.compactAbstract && parsed.meta.compactAbstractSourceHash === sha256Hex(parsed.body.trim())
        ? {
            compactAbstract: parsed.meta.compactAbstract,
            compactAbstractSourceHash: parsed.meta.compactAbstractSourceHash,
          }
        : {}),
      abstract: summarizeText(parsed.body, 280),
      overview: summarizeText(parsed.body, 900),
      relatedPaths: parsed.meta.relatedPaths ?? [],
      ...(parsed.meta.sourceCommit ? { sourceCommit: parsed.meta.sourceCommit } : {}),
      ...(parsed.meta.staleVerifiedCommit ? { staleVerifiedCommit: parsed.meta.staleVerifiedCommit } : {}),
      ...(parsed.meta.staleVerifiedAt ? { staleVerifiedAt: parsed.meta.staleVerifiedAt } : {}),
      ...(parsed.meta.staleReason ? { staleReason: parsed.meta.staleReason } : {}),
      ...(parsed.meta.staleChangedFiles ? { staleChangedFiles: parsed.meta.staleChangedFiles } : {}),
      ...(parsed.meta.sourceRef ? { sourceRef: parsed.meta.sourceRef } : {}),
      ...(parsed.meta.sourceBotId ? { sourceBotId: parsed.meta.sourceBotId } : {}),
      ...(parsed.meta.projectId ? { projectId: parsed.meta.projectId } : {}),
      ...(parsed.meta.groupId ? { groupId: parsed.meta.groupId } : {}),
      ...(parsed.meta.botId ? { botId: parsed.meta.botId } : {}),
      hitCount: parsed.meta.hitCount ?? 0,
      ...(parsed.meta.lastHitAt ? { lastHitAt: parsed.meta.lastHitAt } : {}),
      ...(parsed.meta.injectedCount !== undefined ? { injectedCount: parsed.meta.injectedCount } : {}),
      ...(parsed.meta.lastInjectedAt ? { lastInjectedAt: parsed.meta.lastInjectedAt } : {}),
      readCount: parsed.meta.readCount ?? 0,
      ...(parsed.meta.lastReadAt ? { lastReadAt: parsed.meta.lastReadAt } : {}),
      createdAt: parsed.meta.createdAt || updatedAt,
      updatedAt,
      ...(parsed.meta.forgottenAt ? { forgottenAt: parsed.meta.forgottenAt } : {}),
      ...(parsed.meta.purgeAt ? { purgeAt: parsed.meta.purgeAt } : {}),
      ...(parsed.meta.supersededById ? { supersededById: parsed.meta.supersededById } : {}),
      ...(parsed.meta.promotedToUri ? { promotedToUri: parsed.meta.promotedToUri } : {}),
      ...(parsed.meta.legacySourceKey ? { legacySourceKey: parsed.meta.legacySourceKey } : {}),
    };
  }

  entryDiskPath(uri: string): string {
    const rel = safeRelativeFromUri(uri);
    const full = path.resolve(this.entriesRootDir, rel);
    const base = path.resolve(this.entriesRootDir);
    if (!full.startsWith(`${base}${path.sep}`) && full !== base) {
      throw new Error("memory_uri_invalid");
    }
    return full;
  }

  private async persistIndexNow(): Promise<void> {
    const doc: GovernanceIndexFile = {
      version: 1,
      updatedAt: new Date().toISOString(),
      entries: [...this.byId.values()],
    };
    this.indexDirty = false;
    await atomicWriteFile(this.indexFilePath, `${JSON.stringify(doc, null, 2)}\n`);
  }

  private async persistProposalsNow(): Promise<void> {
    const pending = this.proposals.filter((p) => p.status === "pending_approval");
    const history = this.proposals.filter((p) => p.status !== "pending_approval");
    const keepHistorySlots = Math.max(0, MAX_PROPOSALS - pending.length);
    const bounded = [...history.slice(-keepHistorySlots), ...pending];
    this.proposals = bounded;
    await atomicWriteFile(this.proposalsFilePath, `${JSON.stringify(bounded, null, 2)}\n`);
  }

  private async persistConflictsNow(next: MemoryConflict[]): Promise<void> {
    const bounded = next.slice(-MAX_CONFLICTS);
    await atomicWriteFile(this.conflictsFilePath, `${JSON.stringify(bounded, null, 2)}\n`);
    this.conflicts = bounded;
  }

  private async persistFingerprintsNow(): Promise<void> {
    const all = this.fingerprintMatcher.listAll();
    await atomicWriteFile(this.fingerprintsFilePath, `${JSON.stringify(all, null, 2)}\n`);
  }

  async listEntries(): Promise<MemoryEntryIndexRecord[]> {
    await this.ensureLoaded();
    return [...this.byId.values()];
  }

  async getEntryById(id: string): Promise<MemoryEntryIndexRecord | undefined> {
    await this.ensureLoaded();
    return this.byId.get(id);
  }

  async getEntryByUri(uri: string): Promise<MemoryEntryIndexRecord | undefined> {
    await this.ensureLoaded();
    return this.byUri.get(normalizeVikingUri(uri));
  }

  async hasLegacySourceKey(legacySourceKey: string): Promise<boolean> {
    await this.ensureLoaded();
    for (const entry of this.byId.values()) {
      if (entry.legacySourceKey === legacySourceKey) return true;
    }
    return false;
  }

  async readEntryBody(uri: string): Promise<{ title?: string; body: string; raw: string } | undefined> {
    try {
      const diskPath = this.entryDiskPath(uri);
      const raw = await fs.readFile(diskPath, "utf8");
      const parsed = parseMemoryFrontmatter(raw);
      return { title: parsed.title, body: parsed.body, raw };
    } catch {
      return undefined;
    }
  }

  async writeEntry(record: MemoryEntryIndexRecord, contentBody: string, expectedVersion?: number): Promise<MemoryEntryIndexRecord> {
    await this.ensureLoaded();
    return await this.enqueueWrite(async () => {
      if (expectedVersion !== undefined && this.byId.get(record.id)?.version !== expectedVersion) {
        throw new MemoryGovernanceError("条目已变更，请刷新后重试", "memory_version_conflict", 409);
      }
      const bodyHash = sha256Hex(contentBody.trim());
      const keepCompact = Boolean(
        record.compactAbstract?.trim() && record.compactAbstractSourceHash === bodyHash,
      );
      const stored: MemoryEntryIndexRecord = {
        ...record,
        abstract: summarizeText(contentBody, 280),
        overview: summarizeText(contentBody, 900),
      };
      if (keepCompact) {
        stored.compactAbstract = record.compactAbstract!.trim();
        stored.compactAbstractSourceHash = bodyHash;
      } else {
        delete stored.compactAbstract;
        delete stored.compactAbstractSourceHash;
      }
      if (stored.status !== "stale") {
        delete stored.staleVerifiedCommit;
        delete stored.staleVerifiedAt;
      }
      const markdown = formatMemoryMarkdownWithFrontmatter(
        toFrontmatterMeta(stored),
        stored.title,
        contentBody,
      );
      await atomicWriteFile(this.entryDiskPath(stored.uri), markdown);
      this.byId.set(stored.id, stored);
      this.byUri.set(stored.uri, stored);
      this.bumpGovernanceRevision();
      await this.persistIndexNow();
      return stored;
    });
  }

  async migrateEntryUri(
    nextRecord: MemoryEntryIndexRecord,
    oldUri: string,
    contentBody: string,
    expectedVersion?: number,
  ): Promise<MemoryEntryIndexRecord> {
    await this.ensureLoaded();
    return await this.enqueueWrite(async () => {
      if (expectedVersion !== undefined && (this.byUri.get(oldUri)?.version !== expectedVersion || this.byUri.has(nextRecord.uri))) {
        throw new MemoryGovernanceError("条目已变更，请刷新后重试", "memory_version_conflict", 409);
      }
      const bodyHash = sha256Hex(contentBody.trim());
      const keepCompact = Boolean(
        nextRecord.compactAbstract?.trim() && nextRecord.compactAbstractSourceHash === bodyHash,
      );
      const stored: MemoryEntryIndexRecord = {
        ...nextRecord,
        abstract: summarizeText(contentBody, 280),
        overview: summarizeText(contentBody, 900),
      };
      if (keepCompact) {
        stored.compactAbstract = nextRecord.compactAbstract!.trim();
        stored.compactAbstractSourceHash = bodyHash;
      } else {
        delete stored.compactAbstract;
        delete stored.compactAbstractSourceHash;
      }
      const markdown = formatMemoryMarkdownWithFrontmatter(
        toFrontmatterMeta(stored),
        stored.title,
        contentBody,
      );
      // 先写新路径再删旧路径，确保迁移失败时旧条目完整无损
      await atomicWriteFile(this.entryDiskPath(stored.uri), markdown);
      if (oldUri !== stored.uri) {
        this.byUri.delete(oldUri);
        await fs.rm(this.entryDiskPath(oldUri), { force: true }).catch(() => undefined);
      }
      this.byId.set(stored.id, stored);
      this.byUri.set(stored.uri, stored);
      this.bumpGovernanceRevision();
      await this.persistIndexNow();
      return stored;
    });
  }

  async deleteEntryPermanent(id: string): Promise<MemoryEntryIndexRecord | undefined> {
    await this.ensureLoaded();
    return await this.enqueueWrite(async () => {
      const existing = this.byId.get(id);
      if (!existing) return undefined;
      await fs.rm(this.entryDiskPath(existing.uri), { force: true }).catch(() => undefined);
      this.byId.delete(id);
      this.byUri.delete(existing.uri);
      this.bumpGovernanceRevision();
      await this.persistIndexNow();
      return existing;
    });
  }

  async purgeExpiredTrashWithUris(
    nowMs = Date.now(),
    mode: "expired_only" | "all" = "expired_only",
    limit = 100,
  ): Promise<Array<{ id: string; uri: string }>> {
    await this.ensureLoaded();
    return await this.enqueueWrite(async () => {
      const targets: MemoryEntryIndexRecord[] = [];
      for (const item of this.byId.values()) {
        if (item.status !== "forgotten" && item.status !== "superseded") continue;
        if (mode === "expired_only") {
          const purgeMs = item.purgeAt ? Date.parse(item.purgeAt) : Number.NaN;
          if (!Number.isFinite(purgeMs) || purgeMs > nowMs) continue;
        }
        targets.push(item);
        if (targets.length >= limit) break;
      }
      if (targets.length === 0) return [];
      const purged: Array<{ id: string; uri: string }> = [];
      for (const item of targets) {
        await fs.rm(this.entryDiskPath(item.uri), { force: true }).catch(() => undefined);
        this.byId.delete(item.id);
        this.byUri.delete(item.uri);
        purged.push({ id: item.id, uri: item.uri });
      }
      this.bumpGovernanceRevision();
      await this.persistIndexNow();
      return purged;
    });
  }

  async purgeExpiredTrash(nowMs = Date.now(), mode: "expired_only" | "all" = "expired_only", limit = 100): Promise<string[]> {
    const purged = await this.purgeExpiredTrashWithUris(nowMs, mode, limit);
    return purged.map((item) => item.id);
  }

  private scheduleHitIndexFlush(): void {
    this.indexDirty = true;
    if (!this.hitFlushTimer) {
      this.hitFlushTimer = setTimeout(() => {
        this.hitFlushTimer = undefined;
        if (this.indexDirty) {
          void this.enqueueWrite(() => this.persistIndexNow()).catch(() => undefined);
        }
      }, 500);
      this.hitFlushTimer.unref?.();
    }
  }

  recordRecallHits(uris: string[]): void {
    if (!this.loaded || uris.length === 0) return;
    const nowIso = new Date().toISOString();
    let touched = false;
    for (const rawUri of uris) {
      let uri: string;
      try {
        uri = normalizeVikingUri(rawUri);
      } catch {
        continue;
      }
      const existing = this.byUri.get(uri);
      if (!existing) continue;
      existing.hitCount = (existing.hitCount ?? 0) + 1;
      existing.lastHitAt = nowIso;
      touched = true;
    }
    if (!touched) return;
    this.scheduleHitIndexFlush();
  }

  private async persistDeliveryConfirmationsNow(): Promise<void> {
    const bounded = this.confirmedDeliveryKeyQueue.slice(-MAX_DELIVERY_CONFIRMATIONS_DISK);
    await atomicWriteFile(
      this.deliveryConfirmationsFilePath,
      `${JSON.stringify({ version: 1, keys: bounded }, null, 2)}\n`,
    );
  }

  /**
   * V2 发送确认幂等记账：
   * - 仅在下游确认接受请求（accepted=true 且非 shadowReplay）后记录；
   * - 按 (requestId, contextGeneration, memoryId, version) 幂等去重；
   * - 累加 injectedCount / lastInjectedAt，严禁改写历史 hitCount。
   */
  async confirmDeliveryHits(input: ConfirmMemoryDeliveryInput): Promise<ConfirmMemoryDeliveryResult> {
    if (!input.accepted || input.shadowReplay === true || input.entries.length === 0) {
      return {
        counted: 0,
        deduplicated: 0,
        skipped: input.entries.length,
        delivery: input.accepted ? "accepted" : "failed",
      };
    }
    const requestId = input.requestId.trim();
    const contextGeneration = input.contextGeneration.trim();
    if (!requestId || !contextGeneration) {
      return {
        counted: 0,
        deduplicated: 0,
        skipped: input.entries.length,
        delivery: "accepted",
      };
    }

    await this.ensureLoaded();
    return await this.enqueueWrite(async () => {
      const nowIso = new Date().toISOString();
      let counted = 0;
      let deduplicated = 0;
      let skipped = 0;

      for (const item of input.entries) {
        let normalizedUri: string;
        try {
          normalizedUri = normalizeVikingUri(item.uri);
        } catch {
          skipped += 1;
          continue;
        }
        if (normalizedUri.includes("/repo-map/")) {
          skipped += 1;
          continue;
        }
        const existing = (item.id ? this.byId.get(item.id) : undefined) ?? this.byUri.get(normalizedUri);
        if (!existing) {
          skipped += 1;
          continue;
        }
        const version = typeof item.version === "number" && Number.isFinite(item.version) && item.version >= 1
          ? Math.trunc(item.version)
          : existing.version;
        const dedupKey = `${requestId}\u0000${contextGeneration}\u0000${existing.id}\u0000${version}`;
        if (this.confirmedDeliveryKeySet.has(dedupKey)) {
          deduplicated += 1;
          continue;
        }
        if (this.confirmedDeliveryKeyQueue.length >= MAX_DELIVERY_CONFIRMATIONS_MEM) {
          const evicted = this.confirmedDeliveryKeyQueue.shift();
          if (evicted) this.confirmedDeliveryKeySet.delete(evicted);
        }
        this.confirmedDeliveryKeySet.add(dedupKey);
        this.confirmedDeliveryKeyQueue.push(dedupKey);
        existing.injectedCount = (existing.injectedCount ?? 0) + 1;
        existing.lastInjectedAt = nowIso;
        counted += 1;
      }

      if (counted > 0) {
        await Promise.all([
          this.persistIndexNow(),
          this.persistDeliveryConfirmationsNow(),
        ]);
      }
      return { counted, deduplicated, skipped, delivery: "accepted" as const };
    });
  }

  /** 记录 Agent 通过 memory_read 实际读取 L2 记忆正文的采纳次数（与提示词曝光 hitCount 隔离）。 */
  recordReadAdoption(rawUri: string): void {
    if (!this.loaded || !rawUri) return;
    let uri: string;
    try {
      uri = normalizeVikingUri(rawUri);
    } catch {
      return;
    }
    if (uri.includes("/repo-map/")) return;
    const existing = this.byUri.get(uri);
    if (!existing) return;
    existing.readCount = (existing.readCount ?? 0) + 1;
    existing.lastReadAt = new Date().toISOString();
    this.scheduleHitIndexFlush();
  }

  async markProjectEntriesStale(
    projectId: string,
    changedPaths: string[],
    commitSha: string,
  ): Promise<string[]> {
    await this.ensureLoaded();
    if (changedPaths.length === 0) return [];
    const changedNormalized = changedPaths
      .map((p) => normalizeRepoRelPath(p))
      .filter((p) => p.length > 0 && p !== ".");
    if (changedNormalized.length === 0) return [];
    const nonTestChanged = changedNormalized.filter((p) => !isPureTestFilePath(p));

    return await this.enqueueWrite(async () => {
      const staleUris: string[] = [];
      const nowIso = new Date().toISOString();

      for (const entry of this.byId.values()) {
        if (entry.projectId !== projectId) continue;
        if (entry.status !== "active") continue;
        if (STALE_EXEMPT_KINDS.has(entry.kind)) continue;
        const entryTargetsTestFile = entry.relatedPaths.some((p) => isPureTestFilePath(p));
        const effectiveChanged = entryTargetsTestFile ? changedNormalized : nonTestChanged;
        if (effectiveChanged.length === 0) continue;
        const hits = entry.relatedPaths.filter((p) => isRelatedPathImpacted(p, effectiveChanged));
        if (hits.length === 0) continue;

        const disk = await this.readEntryBody(entry.uri);
        const body = disk?.body ?? entry.overview ?? entry.abstract;
        const updated: MemoryEntryIndexRecord = {
          ...entry,
          version: entry.version + 1,
          status: "stale",
          staleReason: `关联文件 ${hits.slice(0, 2).join(", ")} 已于提交 ${commitSha.slice(0, 8)} 变更`,
          staleChangedFiles: hits.slice(0, 20),
          updatedAt: nowIso,
        };
        const markdown = formatMemoryMarkdownWithFrontmatter(
          toFrontmatterMeta(updated),
          updated.title,
          body,
        );
        await atomicWriteFile(this.entryDiskPath(updated.uri), markdown);
        this.byId.set(updated.id, updated);
        this.byUri.set(updated.uri, updated);
        staleUris.push(updated.uri);
      }

      if (staleUris.length > 0) {
        this.bumpGovernanceRevision();
        await this.persistIndexNow();
      }
      return staleUris;
    });
  }

  // ── 负反馈防复燃指纹管理 ──────────────────────────────────────────────────

  async addRejectionFingerprint(input: {
    scope: MemoryScope;
    projectId?: string;
    groupId?: string;
    botId?: string;
    sourceEntryId?: string;
    sourceProposalId?: string;
    title: string;
    content: string;
    reason?: string;
  }): Promise<RejectionFingerprint> {
    await this.ensureLoaded();
    return await this.enqueueWrite(async () => {
      const fp = this.fingerprintMatcher.createAndAdd(input);
      await this.persistFingerprintsNow();
      return fp;
    });
  }

  async removeFingerprintsBySourceEntryId(sourceEntryId: string): Promise<number> {
    await this.ensureLoaded();
    return await this.enqueueWrite(async () => {
      const removed = this.fingerprintMatcher.removeBySourceEntryId(sourceEntryId);
      if (removed > 0) {
        await this.persistFingerprintsNow();
      }
      return removed;
    });
  }

  async removeMatchingFingerprintForManualCreate(input: {
    scope: MemoryScope;
    projectId?: string;
    groupId?: string;
    botId?: string;
    title: string;
    content: string;
  }): Promise<number> {
    await this.ensureLoaded();
    return await this.enqueueWrite(async () => {
      const removed = this.fingerprintMatcher.removeMatchingForManualCreate(input);
      if (removed > 0) {
        await this.persistFingerprintsNow();
      }
      return removed;
    });
  }

  // ── L3 待审提案与快照管理 ──────────────────────────────────────────────────

  async listProposals(): Promise<ConstitutionProposal[]> {
    await this.ensureLoaded();
    return [...this.proposals];
  }

  async getProposal(id: string): Promise<ConstitutionProposal | undefined> {
    await this.ensureLoaded();
    return this.proposals.find((p) => p.id === id);
  }

  async appendProposal(proposal: ConstitutionProposal): Promise<ConstitutionProposal> {
    await this.ensureLoaded();
    return await this.enqueueWrite(async () => {
      this.proposals.push(proposal);
      await this.persistProposalsNow();
      return proposal;
    });
  }

  async updateProposal(
    id: string,
    updater: (current: ConstitutionProposal) => ConstitutionProposal,
  ): Promise<ConstitutionProposal | undefined> {
    await this.ensureLoaded();
    return await this.enqueueWrite(async () => {
      const idx = this.proposals.findIndex((p) => p.id === id);
      if (idx < 0) return undefined;
      const next = updater(this.proposals[idx]!);
      this.proposals[idx] = next;
      await this.persistProposalsNow();
      return next;
    });
  }

  async saveApprovalSnapshot(snapshot: ApprovalRollbackSnapshot): Promise<void> {
    await fs.mkdir(this.snapshotsDir, { recursive: true, mode: 0o700 });
    const filePath = path.join(this.snapshotsDir, `${snapshot.proposalId}.json`);
    await atomicWriteFile(filePath, `${JSON.stringify(snapshot, null, 2)}\n`);
  }

  async loadApprovalSnapshot(proposalId: string): Promise<ApprovalRollbackSnapshot | undefined> {
    const filePath = path.join(this.snapshotsDir, `${proposalId}.json`);
    return await readJsonSafe<ApprovalRollbackSnapshot>(filePath);
  }

  async deleteApprovalSnapshot(proposalId: string): Promise<void> {
    const filePath = path.join(this.snapshotsDir, `${proposalId}.json`);
    await fs.rm(filePath, { force: true }).catch(() => undefined);
  }

  async cleanupExpiredSnapshots(nowMs = Date.now()): Promise<void> {
    const files = await fs.readdir(this.snapshotsDir).catch(() => []);
    for (const file of files) {
      if (!file.endsWith(".json")) continue;
      const full = path.join(this.snapshotsDir, file);
      const snap = await readJsonSafe<ApprovalRollbackSnapshot>(full);
      if (!snap || Date.parse(snap.expiresAt) <= nowMs) {
        await fs.rm(full, { force: true }).catch(() => undefined);
      }
    }
  }

  // ── 冲突队列管理 ──────────────────────────────────────────────────────────

  async listConflicts(): Promise<MemoryConflict[]> {
    await this.ensureLoaded();
    return [...this.conflicts];
  }

  async getConflict(id: string): Promise<MemoryConflict | undefined> {
    await this.ensureLoaded();
    return this.conflicts.find((c) => c.id === id);
  }

  async appendConflict(conflict: MemoryConflict): Promise<MemoryConflict> {
    return (await this.upsertConflict(conflict, true))!;
  }

  async refreshOpenConflict(conflict: MemoryConflict): Promise<MemoryConflict | undefined> {
    return this.upsertConflict(conflict, false);
  }

  private async upsertConflict(conflict: MemoryConflict, insert: boolean): Promise<MemoryConflict | undefined> {
    await this.ensureLoaded();
    return commitConflict(this, () => this.enqueueWrite(async () => {
      const next = [...this.conflicts];
      const idx = conflict.status === "open" ? next.findIndex(c => sameDraft(c,conflict)) : -1;
      if (idx >= 0) {
        const old = next[idx]!;
        const sameVersion = old.existingSnapshot.version === conflict.existingSnapshot.version;
        if (!sameVersion && !insert) return undefined;
        const merged = { ...old, incomingDraft: conflict.incomingDraft, updatedAt: new Date().toISOString(),
          existingSnapshot: conflict.existingSnapshot, autoDecision: sameVersion ? old.autoDecision ?? conflict.autoDecision : conflict.autoDecision };
        next[idx] = merged;
        await this.persistConflictsNow(next);
        return merged;
      }
      if (!insert) return undefined;
      next.push(conflict);
      await this.persistConflictsNow(next);
      return conflict;
    }));
  }

  async resolveDuplicates(duplicates: MemoryConflict[], at: string): Promise<void> {
    if (!duplicates.length) return;
    const removed = new Set(duplicates);
    await this.enqueueWrite(() => this.persistConflictsNow(this.conflicts.map(c => !removed.has(c) ? c : {
      ...c, status:"resolved", resolution:"keep_old", resolvedAt:at, autoResolved:true,
      autoDecision:{ verdict:"keep_existing", mode:"rule", confidence:1, reason:"重复冲突自动归并去重", decidedAt:at },
    })));
  }

  async updateConflict(
    id: string,
    updater: (current: MemoryConflict) => MemoryConflict,
  ): Promise<MemoryConflict | undefined> {
    await this.ensureLoaded();
    return await this.enqueueWrite(async () => {
      const idx = this.conflicts.findIndex((c) => c.id === id);
      if (idx < 0) return undefined;
      const next = updater(this.conflicts[idx]!);
      const rows = [...this.conflicts];
      rows[idx] = next;
      await this.persistConflictsNow(rows);
      return next;
    });
  }
}

function normalizeStoredProposal(raw: unknown): ConstitutionProposal | undefined {
  if (!raw || typeof raw !== "object") return undefined;
  const obj = raw as Record<string, unknown>;
  if (typeof obj.id !== "string" || typeof obj.title !== "string") return undefined;

  if (obj.diff && typeof obj.diff === "object" && typeof obj.targetType === "string") {
    return obj as unknown as ConstitutionProposal;
  }

  // 兼容升级 Phase 1A 写入的轻量 PendingConstitutionProposal
  const content = typeof obj.content === "string" ? obj.content : "";
  const scopeContext = (obj.scopeContext && typeof obj.scopeContext === "object"
    ? obj.scopeContext
    : {}) as { projectId?: string; botId?: string; groupId?: string };
  return {
    id: obj.id,
    targetType: "project_constitution",
    operation: "create",
    title: obj.title,
    kind: (typeof obj.kind === "string" ? obj.kind : "rule") as MemoryProposalKind,
    scopeContext,
    diff: {
      beforeText: "",
      afterText: content,
      beforeHash: sha256Hex(""),
      patchSummary: `新增宪法级规则：${obj.title.slice(0, 60)}`,
    },
    rationale: "源自任务执行过程中提出的宪法级规则提案",
    evidence: {
      ...(typeof obj.sourceRef === "string" ? { sourceRef: obj.sourceRef } : {}),
      ...(Array.isArray(obj.relatedPaths) ? { relatedPaths: obj.relatedPaths.map(String) } : {}),
      ...(scopeContext.botId ? { sourceBotId: scopeContext.botId } : {}),
      ...(scopeContext.groupId ? { sourceGroupId: scopeContext.groupId } : {}),
    },
    impactScope: {
      affectedBots: scopeContext.botId ? [scopeContext.botId] : [],
      affectedProjects: scopeContext.projectId ? [scopeContext.projectId] : [],
    },
    status: (typeof obj.status === "string" ? obj.status : "pending_approval") as ConstitutionProposal["status"],
    createdAt: typeof obj.createdAt === "string" ? obj.createdAt : new Date().toISOString(),
  };
}
