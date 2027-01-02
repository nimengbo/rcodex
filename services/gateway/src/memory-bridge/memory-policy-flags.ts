import { DEFAULT_DEDUPE_REFRESH_TURNS, DEFAULT_MANDATORY_ANCHOR_TURNS } from "./memory-injection-ledger.js";
import { randomBytes } from "node:crypto";
import fsSync from "node:fs";
import fs from "node:fs/promises";
import path from "node:path";

const POLICY_FLAGS_FILE = "policy-flags.json";
const POLICY_STAT_THROTTLE_MS = 250;
const MAX_SOFT_TIMEOUT_MS = 10_000;
const MIN_SOFT_TIMEOUT_MS = 50;

export type MemoryP1PolicyMode = "off" | "shadow" | "active";

export interface MemoryP1PolicyConfig {
  mode: MemoryP1PolicyMode;
  incrementalDedupe: boolean;       // P1-A
  compactRepoMapAndMemory: boolean; // P1-B
  localFirstSearch: boolean;        // P1-C
  targetedDistillContext: boolean;  // P1-D
  remoteSoftTimeoutMs: number;      // 默认 700
  dedupeRefreshTurns: number;       // 默认 12
  mandatoryAnchorTurns: number;     // 默认 6
}

export interface MemoryP1PolicyFlagsFile {
  version?: 1;
  global?: Partial<MemoryP1PolicyConfig>;
  projects?: Record<string, Partial<MemoryP1PolicyConfig>>;
}

export const DEFAULT_MEMORY_P1_POLICY: MemoryP1PolicyConfig = {
  mode: "off",
  incrementalDedupe: true,
  compactRepoMapAndMemory: true,
  localFirstSearch: true,
  targetedDistillContext: true,
  remoteSoftTimeoutMs: 700,
  dedupeRefreshTurns: DEFAULT_DEDUPE_REFRESH_TURNS,
  mandatoryAnchorTurns: DEFAULT_MANDATORY_ANCHOR_TURNS,
};

function sanitizeMode(raw: unknown, fallback: MemoryP1PolicyMode): MemoryP1PolicyMode {
  return raw === "off" || raw === "shadow" || raw === "active" ? raw : fallback;
}

function sanitizeBool(raw: unknown, fallback: boolean): boolean {
  return typeof raw === "boolean" ? raw : fallback;
}

function sanitizeIntRange(raw: unknown, fallback: number, min: number, max: number): number {
  if (typeof raw !== "number" || !Number.isFinite(raw)) return fallback;
  return Math.max(min, Math.min(max, Math.trunc(raw)));
}

function envBoolean(name: string): boolean | undefined {
  const val = process.env[name]?.trim().toLowerCase();
  if (val === "1" || val === "true" || val === "yes" || val === "on") return true;
  if (val === "0" || val === "false" || val === "no" || val === "off") return false;
  return undefined;
}

function envInt(name: string): number | undefined {
  const raw = process.env[name]?.trim();
  if (!raw) return undefined;
  const num = Number(raw);
  return Number.isFinite(num) ? Math.trunc(num) : undefined;
}

export function resolveEnvDefaultPolicy(): MemoryP1PolicyConfig {
  const mode = sanitizeMode(process.env.RCODEX_MEMORY_P1_MODE?.trim().toLowerCase(), DEFAULT_MEMORY_P1_POLICY.mode);
  const timeout = envInt("RCODEX_MEMORY_P1_REMOTE_SOFT_TIMEOUT_MS");
  const refresh = envInt("RCODEX_MEMORY_P1_DEDUPE_REFRESH_TURNS");
  const anchor = envInt("RCODEX_MEMORY_P1_MANDATORY_ANCHOR_TURNS");
  return {
    mode,
    incrementalDedupe: envBoolean("RCODEX_MEMORY_P1_INCREMENTAL_DEDUPE") ?? DEFAULT_MEMORY_P1_POLICY.incrementalDedupe,
    compactRepoMapAndMemory:
      envBoolean("RCODEX_MEMORY_P1_COMPACT_REPO_MAP") ?? DEFAULT_MEMORY_P1_POLICY.compactRepoMapAndMemory,
    localFirstSearch: envBoolean("RCODEX_MEMORY_P1_LOCAL_FIRST_SEARCH") ?? DEFAULT_MEMORY_P1_POLICY.localFirstSearch,
    targetedDistillContext:
      envBoolean("RCODEX_MEMORY_P1_TARGETED_DISTILL") ?? DEFAULT_MEMORY_P1_POLICY.targetedDistillContext,
    remoteSoftTimeoutMs: sanitizeIntRange(timeout, DEFAULT_MEMORY_P1_POLICY.remoteSoftTimeoutMs, MIN_SOFT_TIMEOUT_MS, MAX_SOFT_TIMEOUT_MS),
    dedupeRefreshTurns: sanitizeIntRange(refresh, DEFAULT_MEMORY_P1_POLICY.dedupeRefreshTurns, 1, 50),
    mandatoryAnchorTurns: sanitizeIntRange(anchor, DEFAULT_MEMORY_P1_POLICY.mandatoryAnchorTurns, 0, 20),
  };
}

function mergePolicy(base: MemoryP1PolicyConfig, patch?: Partial<MemoryP1PolicyConfig>): MemoryP1PolicyConfig {
  if (!patch) return { ...base };
  return {
    mode: sanitizeMode(patch.mode, base.mode),
    incrementalDedupe: sanitizeBool(patch.incrementalDedupe, base.incrementalDedupe),
    compactRepoMapAndMemory: sanitizeBool(patch.compactRepoMapAndMemory, base.compactRepoMapAndMemory),
    localFirstSearch: sanitizeBool(patch.localFirstSearch, base.localFirstSearch),
    targetedDistillContext: sanitizeBool(patch.targetedDistillContext, base.targetedDistillContext),
    remoteSoftTimeoutMs: sanitizeIntRange(
      patch.remoteSoftTimeoutMs,
      base.remoteSoftTimeoutMs,
      MIN_SOFT_TIMEOUT_MS,
      MAX_SOFT_TIMEOUT_MS,
    ),
    dedupeRefreshTurns: sanitizeIntRange(patch.dedupeRefreshTurns, base.dedupeRefreshTurns, 1, 50),
    mandatoryAnchorTurns: sanitizeIntRange(patch.mandatoryAnchorTurns, base.mandatoryAnchorTurns, 0, 20),
  };
}

function normalizeFlagsFile(raw: unknown): MemoryP1PolicyFlagsFile {
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) {
    return { version: 1 };
  }
  const obj = raw as Record<string, unknown>;
  // 兼容直接把 MemoryP1PolicyConfig 写在根层，或使用 { global, projects } 分层结构
  const rootPatch: Partial<MemoryP1PolicyConfig> = {};
  if (obj.mode !== undefined) rootPatch.mode = obj.mode as MemoryP1PolicyMode;
  if (obj.incrementalDedupe !== undefined) rootPatch.incrementalDedupe = obj.incrementalDedupe as boolean;
  if (obj.compactRepoMapAndMemory !== undefined) {
    rootPatch.compactRepoMapAndMemory = obj.compactRepoMapAndMemory as boolean;
  }
  if (obj.localFirstSearch !== undefined) rootPatch.localFirstSearch = obj.localFirstSearch as boolean;
  if (obj.targetedDistillContext !== undefined) {
    rootPatch.targetedDistillContext = obj.targetedDistillContext as boolean;
  }
  if (obj.remoteSoftTimeoutMs !== undefined) rootPatch.remoteSoftTimeoutMs = obj.remoteSoftTimeoutMs as number;
  if (obj.dedupeRefreshTurns !== undefined) rootPatch.dedupeRefreshTurns = obj.dedupeRefreshTurns as number;
  if (obj.mandatoryAnchorTurns !== undefined) rootPatch.mandatoryAnchorTurns = obj.mandatoryAnchorTurns as number;

  const globalRaw =
    obj.global && typeof obj.global === "object" && !Array.isArray(obj.global)
      ? (obj.global as Partial<MemoryP1PolicyConfig>)
      : {};
  const mergedGlobal = { ...rootPatch, ...globalRaw };

  const projects: Record<string, Partial<MemoryP1PolicyConfig>> = {};
  if (obj.projects && typeof obj.projects === "object" && !Array.isArray(obj.projects)) {
    for (const [k, v] of Object.entries(obj.projects as Record<string, unknown>)) {
      const cleanKey = k.trim();
      if (!cleanKey || !v || typeof v !== "object" || Array.isArray(v)) continue;
      projects[cleanKey] = v as Partial<MemoryP1PolicyConfig>;
    }
  }

  return {
    version: 1,
    ...(Object.keys(mergedGlobal).length > 0 ? { global: mergedGlobal } : {}),
    ...(Object.keys(projects).length > 0 ? { projects } : {}),
  };
}

async function atomicWriteJson(filePath: string, payload: unknown): Promise<void> {
  await fs.mkdir(path.dirname(filePath), { recursive: true, mode: 0o700 });
  const tmpPath = `${filePath}.${process.pid}.${randomBytes(6).toString("hex")}.tmp`;
  await fs.writeFile(tmpPath, `${JSON.stringify(payload, null, 2)}\n`, { encoding: "utf8", mode: 0o600 });
  await fs.chmod(tmpPath, 0o600).catch(() => undefined);
  await fs.rename(tmpPath, filePath);
  await fs.chmod(filePath, 0o600).catch(() => undefined);
}

/**
 * 项目级 PR3（P1）策略开关存储：
 * - 文件落盘于 `<dataDir>/memory-cache/policy-flags.json`；
 * - 缺失时使用安全默认 `mode: "off"`（支持环境变量预设与按 `projectId` 覆盖）；
 * - 基于文件 mtimeMs 自动热重读，免重启即时切换 off / shadow / active。
 */
export class MemoryPolicyFlagsStore {
  readonly filePath: string;
  private cachedMtimeMs: number | null = null;
  private lastStatCheckAtMs = 0;
  private fileState: MemoryP1PolicyFlagsFile = { version: 1 };
  private memoryOverride?: MemoryP1PolicyFlagsFile;
  private writeChain: Promise<void> = Promise.resolve();

  constructor(dataDir: string, initialOverride?: MemoryP1PolicyFlagsFile) {
    this.filePath = path.join(dataDir, "memory-cache", POLICY_FLAGS_FILE);
    if (initialOverride) {
      this.memoryOverride = normalizeFlagsFile(initialOverride);
    }
  }

  private reloadIfChangedSync(): void {
    if (this.memoryOverride) return;
    const nowMs = Date.now();
    if (this.lastStatCheckAtMs > 0 && nowMs - this.lastStatCheckAtMs < POLICY_STAT_THROTTLE_MS) {
      return;
    }
    this.lastStatCheckAtMs = nowMs;
    try {
      const stat = fsSync.statSync(this.filePath);
      if (this.cachedMtimeMs === stat.mtimeMs) return;
      const raw = fsSync.readFileSync(this.filePath, "utf8");
      this.fileState = normalizeFlagsFile(JSON.parse(raw));
      this.cachedMtimeMs = stat.mtimeMs;
    } catch {
      this.fileState = { version: 1 };
      this.cachedMtimeMs = null;
    }
  }

  async reload(): Promise<void> {
    if (this.memoryOverride) return;
    const nowMs = Date.now();
    if (this.lastStatCheckAtMs > 0 && nowMs - this.lastStatCheckAtMs < POLICY_STAT_THROTTLE_MS) {
      return;
    }
    this.lastStatCheckAtMs = nowMs;
    try {
      const stat = await fs.stat(this.filePath);
      if (this.cachedMtimeMs === stat.mtimeMs) return;
      const raw = await fs.readFile(this.filePath, "utf8");
      this.fileState = normalizeFlagsFile(JSON.parse(raw));
      this.cachedMtimeMs = stat.mtimeMs;
    } catch {
      this.fileState = { version: 1 };
      this.cachedMtimeMs = null;
    }
  }

  resolvePolicySync(projectId?: string): MemoryP1PolicyConfig {
    this.reloadIfChangedSync();
    return this.resolveFromState(projectId);
  }

  async resolvePolicy(projectId?: string): Promise<MemoryP1PolicyConfig> {
    await this.reload();
    return this.resolveFromState(projectId);
  }

  private resolveFromState(projectId?: string): MemoryP1PolicyConfig {
    const source = this.memoryOverride ?? this.fileState;
    const envBase = resolveEnvDefaultPolicy();
    const globalMerged = mergePolicy(envBase, source.global);
    const cleanProjectId = projectId?.trim();
    if (!cleanProjectId || !source.projects?.[cleanProjectId]) {
      return globalMerged;
    }
    return mergePolicy(globalMerged, source.projects[cleanProjectId]);
  }

  async setPolicy(input: {
    projectId?: string;
    patch: Partial<MemoryP1PolicyConfig>;
    persist?: boolean;
  }): Promise<MemoryP1PolicyConfig> {
    const persist = input.persist !== false;
    if (persist) {
      this.lastStatCheckAtMs = 0;
      await this.reload();
    }
    const baseState = this.memoryOverride ?? this.fileState;
    const nextState: MemoryP1PolicyFlagsFile = {
      version: 1,
      ...(baseState.global ? { global: { ...baseState.global } } : {}),
      ...(baseState.projects ? { projects: { ...baseState.projects } } : {}),
    };
    const cleanProjectId = input.projectId?.trim();
    if (cleanProjectId) {
      nextState.projects = {
        ...(nextState.projects ?? {}),
        [cleanProjectId]: {
          ...(nextState.projects?.[cleanProjectId] ?? {}),
          ...input.patch,
        },
      };
    } else {
      nextState.global = {
        ...(nextState.global ?? {}),
        ...input.patch,
      };
    }

    if (!persist) {
      this.memoryOverride = normalizeFlagsFile(nextState);
      return this.resolveFromState(cleanProjectId);
    }

    this.memoryOverride = undefined;
    const task = this.writeChain
      .catch(() => undefined)
      .then(async () => {
        await atomicWriteJson(this.filePath, nextState);
        const stat = await fs.stat(this.filePath).catch(() => undefined);
        this.fileState = normalizeFlagsFile(nextState);
        this.cachedMtimeMs = stat ? stat.mtimeMs : null;
        this.lastStatCheckAtMs = Date.now();
      });
    this.writeChain = task.then(() => undefined, () => undefined);
    await task;
    return this.resolveFromState(cleanProjectId);
  }

  async flushWrites(): Promise<void> {
    await this.writeChain;
  }
}
