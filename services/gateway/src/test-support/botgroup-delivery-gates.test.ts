import { execFile } from "node:child_process";
import { randomUUID } from "node:crypto";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { promisify } from "node:util";

const execFileAsync = promisify(execFile);

export const MAX_GIT_EVIDENCE_CHARS = 160;
const MAX_CANDIDATE_SHAS = 32;
const FULL_COMMIT_SHA_RE = /^[0-9a-f]{40}$/;
const GIT_RESOLVE_TIMEOUT_MS = 10_000;

/** 交付门禁固定错误码与 HTTP 状态建议常量（未提交 422、不可验证 422、缺审批 403、审批失效 409）。 */
export const DELIVERY_GATE_ERROR_HTTP_STATUS = {
  delivery_uncommitted_changes: 422,
  commit_unverified: 422,
  approval_required: 403,
  approval_expired: 409,
  unauthorized_remote_ref_change: 403,
} as const;

export type DeliveryGateErrorCode = keyof typeof DELIVERY_GATE_ERROR_HTTP_STATUS;

export type DeliveryCommitState =
  | "committed"
  | "partial"
  | "uncommitted"
  | "clean"
  | "unknown";
export type DeliveryGatesMode = "shadow" | "enforced";
export type DeliveryHandoffIntent =
  | "review"
  | "test"
  | "qa"
  | "ops"
  | "release"
  | "merge"
  | "deploy"
  | "handoff"
  | "info"
  | "clarify"
  | (string & {});

export interface UncommittedDeliveryGateInput {
  commitState?: DeliveryCommitState | null;
  uncommittedCount?: number;
  /** 显式标记 Git 证据缺失或采集失败时，禁止默认视为 clean。 */
  evidenceMissing?: boolean;
  collectionFailed?: boolean;
  evidenceError?: string;
  handoffIntent?: DeliveryHandoffIntent;
  targetRole?: string;
  deliveryGatesMode: DeliveryGatesMode;
}

export interface UncommittedDeliveryGateResult {
  allowed: boolean;
  blocked: boolean;
  mode: DeliveryGatesMode;
  code: "delivery_uncommitted_changes" | null;
  httpStatus: 422 | null;
  reason: string | null;
  commitState: DeliveryCommitState;
  uncommittedCount: number;
  evidenceMissing: boolean;
  requiresGate: boolean;
}

const GATED_INTENTS = new Set([
  "review",
  "test",
  "qa",
  "ops",
  "release",
  "merge",
  "deploy",
  "handoff",
]);

const NON_GATED_INTENTS = new Set(["info", "clarify"]);

const GATED_TARGET_ROLES = new Set([
  "review",
  "reviewer",
  "qa",
  "test",
  "tester",
  "ops",
  "lead",
  "specialist",
]);

const VALID_KNOWN_COMMIT_STATES = new Set<DeliveryCommitState>([
  "committed",
  "partial",
  "uncommitted",
  "clean",
]);

function requiresDeliveryGate(
  handoffIntent?: DeliveryHandoffIntent,
  targetRole?: string,
): boolean {
  const intent = handoffIntent?.trim().toLowerCase();
  if (intent) {
    if (NON_GATED_INTENTS.has(intent)) return false;
    if (GATED_INTENTS.has(intent)) return true;
  }
  const role = targetRole?.trim().toLowerCase();
  if (role && GATED_TARGET_ROLES.has(role)) return true;
  return !intent && !role;
}

/**
 * 零 Token 未提交交付硬门禁：
 * - 实施交付路径下缺失 Git 证据（undefined / 采集失败 / unknown）禁止默认视为 clean，必须拒放或告警；
 * - shadow 模式下仅产出结构化告警，不阻断交棒；
 * - enforced 模式下存在未提交/部分提交改动或缺失 Git 证据时阻断交付，返回 delivery_uncommitted_changes / 422。
 */
export function evaluateUncommittedDeliveryGate(
  input: UncommittedDeliveryGateInput,
): UncommittedDeliveryGateResult {
  const mode: DeliveryGatesMode = input.deliveryGatesMode === "enforced" ? "enforced" : "shadow";
  const uncommittedCount =
    typeof input.uncommittedCount === "number"
    && Number.isFinite(input.uncommittedCount)
    && input.uncommittedCount > 0
      ? Math.floor(input.uncommittedCount)
      : 0;
  const requiresGate = requiresDeliveryGate(input.handoffIntent, input.targetRole);
  const rawState = input.commitState;
  const hasKnownValidState =
    typeof rawState === "string" && VALID_KNOWN_COMMIT_STATES.has(rawState as DeliveryCommitState);
  const evidenceMissing = Boolean(
    input.evidenceMissing
    || input.collectionFailed
    || !hasKnownValidState
    || rawState === "unknown",
  );
  const commitState: DeliveryCommitState = evidenceMissing
    ? "unknown"
    : (rawState as DeliveryCommitState);

  if (!requiresGate) {
    return {
      allowed: true,
      blocked: false,
      mode,
      code: null,
      httpStatus: null,
      reason: null,
      commitState,
      uncommittedCount,
      evidenceMissing,
      requiresGate,
    };
  }

  if (evidenceMissing) {
    const blocked = mode === "enforced";
    const errDetail = input.evidenceError?.trim() ? `（${input.evidenceError.trim()}）` : "";
    return {
      allowed: !blocked,
      blocked,
      mode,
      code: "delivery_uncommitted_changes",
      httpStatus: DELIVERY_GATE_ERROR_HTTP_STATUS.delivery_uncommitted_changes,
      reason: blocked
        ? `缺失有效 Git 证据或状态采集失败${errDetail}，禁止默认按 clean 放行，请先核实工作树并完成本地 git commit。`
        : `缺失有效 Git 证据或状态采集失败${errDetail}（shadow 模式仅记录告警，暂不阻断）。`,
      commitState: "unknown",
      uncommittedCount,
      evidenceMissing: true,
      requiresGate,
    };
  }

  const hasUncommitted =
    commitState === "uncommitted" || commitState === "partial" || uncommittedCount > 0;

  if (!hasUncommitted) {
    return {
      allowed: true,
      blocked: false,
      mode,
      code: null,
      httpStatus: null,
      reason: null,
      commitState,
      uncommittedCount,
      evidenceMissing: false,
      requiresGate,
    };
  }

  const countText = uncommittedCount > 0 ? `（${uncommittedCount} 个文件未提交）` : "";
  const stateLabel = commitState === "partial" ? "部分改动未提交" : "存在未提交改动";
  const blocked = mode === "enforced";
  return {
    allowed: !blocked,
    blocked,
    mode,
    code: "delivery_uncommitted_changes",
    httpStatus: DELIVERY_GATE_ERROR_HTTP_STATUS.delivery_uncommitted_changes,
    reason: blocked
      ? `${stateLabel}${countText}，请先完成本地 git commit 后再向下游交棒。`
      : `${stateLabel}${countText}（shadow 模式仅记录告警，暂不阻断）。`,
    commitState,
    uncommittedCount,
    evidenceMissing: false,
    requiresGate,
  };
}

export interface VerifiedGitCommitRef {
  sha?: string;
  hash?: string;
  shortHash?: string;
}

export interface VerifiedGitEvidenceInput {
  branch?: string;
  headSha?: string;
  commits?: readonly (string | VerifiedGitCommitRef)[];
  changedFilesCount?: number;
  commitState?: DeliveryCommitState;
  uncommittedCount?: number;
}

function shortSha(sha?: string): string {
  const cleaned = sha?.trim().toLowerCase() ?? "";
  if (!/^[0-9a-f]{7,40}$/.test(cleaned)) return "";
  return cleaned.slice(0, 7);
}

/**
 * 将实查的 Git 状态格式化为紧凑单行证据胶囊（严格 <= 160 字符）。
 */
export function formatVerifiedGitEvidence(input: VerifiedGitEvidenceInput): string {
  const branch = input.branch?.replace(/\s+/g, " ").trim() || "detached";
  const head = shortSha(input.headSha);
  const commitShas: string[] = [];
  const seen = new Set<string>();
  for (const item of input.commits ?? []) {
    const raw = typeof item === "string" ? item : (item.shortHash ?? item.sha ?? item.hash);
    const s = shortSha(raw);
    if (!s || seen.has(s)) continue;
    seen.add(s);
    commitShas.push(s);
    if (commitShas.length >= 4) break;
  }

  const headPart = head ? ` head=${head}` : "";
  const filesPart =
    typeof input.changedFilesCount === "number"
    && Number.isFinite(input.changedFilesCount)
    && input.changedFilesCount >= 0
      ? ` files=${Math.floor(input.changedFilesCount)}`
      : "";
  const uncommittedPart =
    typeof input.uncommittedCount === "number"
    && Number.isFinite(input.uncommittedCount)
    && input.uncommittedCount > 0
      ? ` uncommitted=${Math.floor(input.uncommittedCount)}`
      : "";
  const statePart =
    input.commitState && input.commitState !== "committed" && input.commitState !== "clean"
      ? ` state=${input.commitState}`
      : "";
  const commitsPart = commitShas.length > 0 ? ` commits=${commitShas.join(",")}` : "";

  const suffix = `${headPart}${commitsPart}${filesPart}${uncommittedPart}${statePart}`;
  const full = `[GIT] branch=${branch}${suffix}`.replace(/[\r\n]+/g, " ");
  if (full.length <= MAX_GIT_EVIDENCE_CHARS) return full;

  // 超长时优先裁剪 commits 列表，再裁剪分支名，确保关键 head/files/uncommitted 不丢失
  const compactWithoutCommits = `[GIT] branch=${branch}${headPart}${filesPart}${uncommittedPart}${statePart}`;
  if (compactWithoutCommits.length <= MAX_GIT_EVIDENCE_CHARS) return compactWithoutCommits;

  const tail = `${headPart}${filesPart}${uncommittedPart}${statePart}`.slice(0, MAX_GIT_EVIDENCE_CHARS - 16);
  const maxBranchLen = Math.max(4, MAX_GIT_EVIDENCE_CHARS - "[GIT] branch=".length - tail.length - 1);
  return `[GIT] branch=${branch.slice(0, maxBranchLen)}…${tail}`.slice(0, MAX_GIT_EVIDENCE_CHARS);
}

const UUID_RE = /\b[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}\b/gi;
const SHA_TOKEN_RE = /(?<![A-Za-z0-9_#-])[0-9a-fA-F]{7,40}(?![A-Za-z0-9_-])/g;
const COMMIT_CONTEXT_RE = /(?:commit|sha|提交|hash|基线|@)\s*[:=#]?\s*$/i;
const PURE_DIGITS_RE = /^\d+$/;
const REPEATED_CHAR_RE = /^([0-9a-f])\1+$/i;
const MIXED_HEX_RE = /^(?=.*\d)(?=.*[a-f])[0-9a-f]+$/i;

export interface ResolvedCommitVerification {
  /** 唯一解析得到的完整 40 位小写 hex SHA；歧义或不存在时为 null。 */
  fullSha: string | null;
  /** 该提交是否归属于目标任务分支。 */
  belongsToTargetBranch: boolean;
  reason?:
    | "not_found"
    | "ambiguous"
    | "wrong_branch"
    | "invalid_sha"
    | "invalid_branch"
    | (string & {});
}

export type ResolveCommitFn = (
  candidateSha: string,
  context: { targetBranch?: string },
) =>
  | ResolvedCommitVerification
  | null
  | undefined
  | Promise<ResolvedCommitVerification | null | undefined>;

export interface DetectUnverifiedShaOptions {
  /** 仅接受完整 40 位 hex SHA；候选 SHA 必须单向唯一前缀命中且无分支校验绕过。 */
  knownValidShas?: Iterable<string>;
  /** 目标任务分支名（提供时必须核验提交属于该分支历史）。 */
  targetBranch?: string;
  /** 真实 Git 仓库路径（未显式传 resolveCommitFn 时自动通过 Git 唯一解析并校验分支归属）。 */
  repoPath?: string;
  /** 自定义提交唯一解析与分支归属核验函数。 */
  resolveCommitFn?: ResolveCommitFn;
}

export interface UnverifiedCommitShaReport {
  code: "commit_unverified" | null;
  httpStatus: 422 | null;
  unverifiedShas: string[];
  verifiedShas: string[];
  /** 每个通过校验的候选 SHA 对应的唯一完整 40 位 SHA。 */
  resolvedShas: Record<string, string>;
  /** 每个未通过校验的候选 SHA 的失败原因（not_found / ambiguous / wrong_branch 等）。 */
  unverifiedReasons: Record<string, string>;
  skippedCount: number;
}

async function execGit(args: string[], cwd: string): Promise<string> {
  const { stdout } = await execFileAsync("git", args, {
    cwd,
    timeout: GIT_RESOLVE_TIMEOUT_MS,
    maxBuffer: 2 * 1024 * 1024,
    env: {
      ...process.env,
      GIT_OPTIONAL_LOCKS: "0",
      // 固定英文 locale，确保 ambiguous 等 stderr 诊断关键字在不同系统语言下稳定可判
      LC_ALL: "C",
      LANG: "C",
    },
  });
  return stdout;
}

/** 校验目标分支/ref 名称合法性，防御以 `-` 开头或含 `..`/控制字符引起的 git 命令行选项注入。 */
function isSafeGitBranchRef(ref: string): boolean {
  if (!ref || ref.length > 256) return false;
  if (ref === "HEAD") return true;
  if (ref.startsWith("-") || ref.startsWith("/") || ref.endsWith("/") || ref.endsWith(".")) {
    return false;
  }
  if (
    ref.includes("..")
    || ref.includes("//")
    || ref.includes("@{")
    || ref.endsWith(".lock")
    || /[\x00-\x20\x7f~^:?*[\\]/.test(ref)
  ) {
    return false;
  }
  return true;
}

/**
 * 基于真实 Git 仓库的唯一提交解析与分支归属校验器：
 * - 通过 `git rev-parse --verify`（LC_ALL=C 且不静默 stderr）唯一解析为完整 40 位 hex SHA（前缀歧义稳定判 ambiguous）；
 * - 严格校验目标分支名防命令行选项注入，并先解析出分支尖端完整 40 位 SHA 再执行 `git merge-base --is-ancestor`。
 */
export function createGitCommitResolver(
  repoPath: string,
  defaultTargetBranch?: string,
): ResolveCommitFn {
  return async (candidateSha, context) => {
    const clean = candidateSha.trim().toLowerCase();
    if (!/^[0-9a-f]{7,40}$/.test(clean)) {
      return { fullSha: null, belongsToTargetBranch: false, reason: "invalid_sha" };
    }

    const branchRef = context.targetBranch?.trim() || defaultTargetBranch?.trim() || "HEAD";
    if (!isSafeGitBranchRef(branchRef)) {
      return { fullSha: null, belongsToTargetBranch: false, reason: "invalid_branch" };
    }

    let resolvedSha = "";
    try {
      resolvedSha = (await execGit(["rev-parse", "--verify", "--end-of-options", `${clean}^{commit}`], repoPath))
        .trim()
        .toLowerCase();
    } catch (error) {
      const stderr = String((error as { stderr?: string }).stderr ?? "").toLowerCase();
      const reason = stderr.includes("ambiguous") ? "ambiguous" : "not_found";
      return { fullSha: null, belongsToTargetBranch: false, reason };
    }

    if (!FULL_COMMIT_SHA_RE.test(resolvedSha) || !resolvedSha.startsWith(clean)) {
      return { fullSha: null, belongsToTargetBranch: false, reason: "invalid_sha" };
    }

    let branchTipSha = "";
    try {
      branchTipSha = (await execGit(["rev-parse", "--verify", "--end-of-options", `${branchRef}^{commit}`], repoPath))
        .trim()
        .toLowerCase();
    } catch {
      return { fullSha: resolvedSha, belongsToTargetBranch: false, reason: "wrong_branch" };
    }
    if (!FULL_COMMIT_SHA_RE.test(branchTipSha)) {
      return { fullSha: resolvedSha, belongsToTargetBranch: false, reason: "wrong_branch" };
    }

    try {
      await execGit(["merge-base", "--is-ancestor", resolvedSha, branchTipSha], repoPath);
      return { fullSha: resolvedSha, belongsToTargetBranch: true };
    } catch {
      return { fullSha: resolvedSha, belongsToTargetBranch: false, reason: "wrong_branch" };
    }
  };
}

/**
 * 扫描文本中声称的 7~40 位 hex commit SHA（过滤 UUID、颜色码、纯数字与占位重复字符），
 * 通过唯一 40 位 SHA 解析与目标任务分支归属校验输出 commit_unverified / 422 报告。
 */
export async function detectUnverifiedCommitShaClaims(
  text: string,
  options: DetectUnverifiedShaOptions = {},
): Promise<UnverifiedCommitShaReport> {
  if (!text) {
    return {
      code: null,
      httpStatus: null,
      unverifiedShas: [],
      verifiedShas: [],
      resolvedShas: {},
      unverifiedReasons: {},
      skippedCount: 0,
    };
  }

  const sanitized = text.replace(UUID_RE, " ");
  const candidates: string[] = [];
  const seen = new Set<string>();
  let skippedCount = 0;

  for (const match of sanitized.matchAll(SHA_TOKEN_RE)) {
    const raw = match[0];
    const normalized = raw.toLowerCase();
    const index = match.index ?? 0;
    const prefix = sanitized.slice(Math.max(0, index - 24), index);
    const hasCommitContext = COMMIT_CONTEXT_RE.test(prefix);

    if (REPEATED_CHAR_RE.test(normalized)) {
      skippedCount += 1;
      continue;
    }
    if (PURE_DIGITS_RE.test(normalized) && !hasCommitContext) {
      skippedCount += 1;
      continue;
    }
    // 非 commit 上下文中要求同时含数字与字母，降低普通英文 hex 单词（如 deadbeef）误报
    if (!MIXED_HEX_RE.test(normalized) && !hasCommitContext) {
      skippedCount += 1;
      continue;
    }
    if (seen.has(normalized)) continue;
    seen.add(normalized);
    candidates.push(normalized);
    if (candidates.length >= MAX_CANDIDATE_SHAS) break;
  }

  // 仅接受完整 40 位 hex SHA，彻底移除宽松双向前缀匹配，杜绝伪造与歧义绕过
  const knownFullShas = Array.from(
    new Set(
      Array.from(options.knownValidShas ?? [])
        .map((sha) => sha.trim().toLowerCase())
        .filter((sha) => FULL_COMMIT_SHA_RE.test(sha)),
    ),
  );

  const resolver: ResolveCommitFn | undefined =
    options.resolveCommitFn
    ?? (options.repoPath ? createGitCommitResolver(options.repoPath, options.targetBranch) : undefined);

  const verifiedShas: string[] = [];
  const unverifiedShas: string[] = [];
  const resolvedShas: Record<string, string> = {};
  const unverifiedReasons: Record<string, string> = {};

  for (const candidate of candidates) {
    // 若配置了 resolver（或要求核验目标分支），一律走唯一解析与分支归属校验
    if (resolver) {
      let resolved: ResolvedCommitVerification | null | undefined;
      try {
        resolved = await resolver(candidate, {
          ...(options.targetBranch ? { targetBranch: options.targetBranch } : {}),
        });
      } catch {
        resolved = null;
      }
      const fullSha = resolved?.fullSha?.trim().toLowerCase() ?? "";
      if (
        resolved
        && FULL_COMMIT_SHA_RE.test(fullSha)
        && fullSha.startsWith(candidate)
        && resolved.belongsToTargetBranch === true
      ) {
        verifiedShas.push(candidate);
        resolvedShas[candidate] = fullSha;
        continue;
      }
      unverifiedShas.push(candidate);
      unverifiedReasons[candidate] =
        resolved?.reason
        ?? (resolved && FULL_COMMIT_SHA_RE.test(fullSha) && !resolved.belongsToTargetBranch
          ? "wrong_branch"
          : "not_found");
      continue;
    }

    // 无 resolver 但要求核验 targetBranch 时无法证明归属，按安全默认判未验证
    if (options.targetBranch) {
      unverifiedShas.push(candidate);
      unverifiedReasons[candidate] = "branch_unverified";
      continue;
    }

    // 仅有 knownValidShas（完整 40 位集合）时，必须单向严格唯一前缀命中（matches.length === 1）
    const matches = knownFullShas.filter((known) => known.startsWith(candidate));
    if (matches.length === 1) {
      verifiedShas.push(candidate);
      resolvedShas[candidate] = matches[0]!;
      continue;
    }
    unverifiedShas.push(candidate);
    unverifiedReasons[candidate] = matches.length > 1 ? "ambiguous" : "not_found";
  }

  return {
    code: unverifiedShas.length > 0 ? "commit_unverified" : null,
    httpStatus: unverifiedShas.length > 0 ? DELIVERY_GATE_ERROR_HTTP_STATUS.commit_unverified : null,
    unverifiedShas,
    verifiedShas,
    resolvedShas,
    unverifiedReasons,
    skippedCount,
  };
}

export interface ReadOnlyGitPushGuardEnv {
  env: NodeJS.ProcessEnv;
  hooksDir: string;
  hookScriptPath: string;
  configIndex: number;
  cleanup: () => void;
}

export function createReadOnlyPrePushHookScript(): string {
  return [
    "#!/usr/bin/env sh",
    'echo "[rcodex-delivery-gate] 已拦截未经授权的 git push（如确需推送远端，请通过受控审批令牌执行）。" >&2',
    "exit 1",
    "",
  ].join("\n");
}

/**
 * 通过 GIT_CONFIG_COUNT / KEY / VALUE 追加注入只读 core.hooksPath（不覆盖已有 GIT_CONFIG_*），
 * 仅拦截 git push，不影响 git commit / git fetch / git status。
 */
export function buildReadOnlyGitPushGuardEnv(
  baseEnv: NodeJS.ProcessEnv = process.env,
  options: { tempParentDir?: string } = {},
): ReadOnlyGitPushGuardEnv {
  const parentDir = options.tempParentDir ?? os.tmpdir();
  const hooksDir = fs.mkdtempSync(path.join(parentDir, "rcodex-ro-hooks-"));
  fs.chmodSync(hooksDir, 0o700);
  const hookScriptPath = path.join(hooksDir, "pre-push");
  fs.writeFileSync(hookScriptPath, createReadOnlyPrePushHookScript(), {
    encoding: "utf8",
    mode: 0o755,
  });
  fs.chmodSync(hookScriptPath, 0o755);

  const env: NodeJS.ProcessEnv = { ...baseEnv };
  const rawCount = Number.parseInt(String(env.GIT_CONFIG_COUNT ?? "0"), 10);
  const configIndex = Number.isInteger(rawCount) && rawCount > 0 ? rawCount : 0;

  env[`GIT_CONFIG_KEY_${configIndex}`] = "core.hooksPath";
  env[`GIT_CONFIG_VALUE_${configIndex}`] = hooksDir;
  env.GIT_CONFIG_COUNT = String(configIndex + 1);
  env.RCODEX_READONLY_PUSH_GUARD = "1";

  let cleaned = false;
  const cleanup = () => {
    if (cleaned) return;
    cleaned = true;
    try {
      fs.rmSync(hooksDir, { recursive: true, force: true });
    } catch {
      // 忽略清理竞争异常
    }
  };

  return { env, hooksDir, hookScriptPath, configIndex, cleanup };
}

export type RemoteRefsInput = string | ReadonlyMap<string, string> | Readonly<Record<string, string>>;

export interface RemoteRefsDiff {
  added: Array<{ ref: string; sha: string }>;
  updated: Array<{ ref: string; beforeSha: string; afterSha: string }>;
  deleted: Array<{ ref: string; sha: string }>;
  hasUnauthorizedChanges: boolean;
  code: "unauthorized_remote_ref_change" | null;
  httpStatus: 403 | null;
}

/**
 * 解析 git for-each-ref refs/remotes 输出（兼容默认 `<sha> <type>\t<ref>` 与 `%(objectname) %(refname)` 两种格式）。
 */
export function parseRemoteRefsSnapshot(input: RemoteRefsInput): Map<string, string> {
  const result = new Map<string, string>();
  if (input instanceof Map) {
    for (const [ref, sha] of input.entries()) {
      const cleanRef = ref.trim();
      const cleanSha = sha.trim().toLowerCase();
      if (cleanRef && /^[0-9a-f]{7,40}$/.test(cleanSha)) result.set(cleanRef, cleanSha);
    }
    return result;
  }
  if (typeof input !== "string") {
    for (const [ref, sha] of Object.entries(input)) {
      const cleanRef = ref.trim();
      const cleanSha = String(sha).trim().toLowerCase();
      if (cleanRef && /^[0-9a-f]{7,40}$/.test(cleanSha)) result.set(cleanRef, cleanSha);
    }
    return result;
  }

  for (const rawLine of input.split(/\r?\n/)) {
    const line = rawLine.trim();
    if (!line) continue;
    const tabMatch = line.match(/^([0-9a-fA-F]{7,40})\s+(\S+)\t(\S+)$/);
    if (tabMatch) {
      const [, sha, type, ref] = tabMatch;
      if (type === "symref" || /^refs\/remotes\/[^/]+\/HEAD$/.test(ref)) continue;
      result.set(ref, sha.toLowerCase());
      continue;
    }
    const spaceMatch = line.match(/^([0-9a-fA-F]{7,40})\s+(refs\/remotes\/\S+)$/);
    if (spaceMatch) {
      if (/^refs\/remotes\/[^/]+\/HEAD$/.test(spaceMatch[2]!)) continue;
      result.set(spaceMatch[2]!, spaceMatch[1]!.toLowerCase());
    }
  }
  return result;
}

/**
 * 对比回合前后 refs/remotes 快照，识别未经授权的远端引用新增、前移或删除。
 */
export function diffRemoteRefsSnapshot(
  before: RemoteRefsInput,
  after: RemoteRefsInput,
  options: { allowedRefs?: Iterable<string>; ignoredRefs?: Iterable<string> } = {},
): RemoteRefsDiff {
  const beforeMap = parseRemoteRefsSnapshot(before);
  const afterMap = parseRemoteRefsSnapshot(after);
  const skip = new Set<string>();
  for (const ref of options.allowedRefs ?? []) skip.add(ref.trim());
  for (const ref of options.ignoredRefs ?? []) skip.add(ref.trim());

  const added: Array<{ ref: string; sha: string }> = [];
  const updated: Array<{ ref: string; beforeSha: string; afterSha: string }> = [];
  const deleted: Array<{ ref: string; sha: string }> = [];

  for (const [ref, afterSha] of afterMap.entries()) {
    if (skip.has(ref)) continue;
    const beforeSha = beforeMap.get(ref);
    if (!beforeSha) {
      added.push({ ref, sha: afterSha });
    } else if (beforeSha !== afterSha) {
      updated.push({ ref, beforeSha, afterSha });
    }
  }

  for (const [ref, beforeSha] of beforeMap.entries()) {
    if (skip.has(ref)) continue;
    if (!afterMap.has(ref)) {
      deleted.push({ ref, sha: beforeSha });
    }
  }

  added.sort((a, b) => a.ref.localeCompare(b.ref));
  updated.sort((a, b) => a.ref.localeCompare(b.ref));
  deleted.sort((a, b) => a.ref.localeCompare(b.ref));

  const hasUnauthorizedChanges = added.length > 0 || updated.length > 0 || deleted.length > 0;
  return {
    added,
    updated,
    deleted,
    hasUnauthorizedChanges,
    code: hasUnauthorizedChanges ? "unauthorized_remote_ref_change" : null,
    httpStatus: hasUnauthorizedChanges
      ? DELIVERY_GATE_ERROR_HTTP_STATUS.unauthorized_remote_ref_change
      : null,
  };
}

/** 受控高危动作白名单：拒绝一切未知 action。 */
export const SCOPED_APPROVAL_ACTIONS = [
  "git.push_feature",
  "pr.create",
  "git.merge_main",
  "deploy.production",
] as const;

export type ScopedApprovalAction = (typeof SCOPED_APPROVAL_ACTIONS)[number];
const VALID_SCOPED_APPROVAL_ACTION_SET = new Set<string>(SCOPED_APPROVAL_ACTIONS);

/** 审批令牌生命周期状态：pending_reconcile 表示高危操作已启动但未闭环/进程崩溃，禁止自动重放。 */
export type ScopedApprovalTokenStatus =
  | "active"
  | "consumed"
  | "pending_reconcile"
  | "expired";

export interface ScopedApprovalToken {
  tokenId: string;
  groupId: string;
  actorBotId: string;
  taskId: string;
  policyVersion: number;
  action: ScopedApprovalAction;
  repo: string;
  branch: string;
  commitSha: string;
  env: string;
  expiresAt: string | number;
  status?: ScopedApprovalTokenStatus;
  consumedAt?: string | number | null;
  reconcileReason?: string | null;
}

export interface ScopedApprovalRequest {
  groupId: string;
  actorBotId: string;
  taskId: string;
  policyVersion: number;
  action: ScopedApprovalAction;
  repo: string;
  branch: string;
  commitSha: string;
  env: string;
  now?: string | number;
}

export interface ScopedApprovalVerifyResult {
  allowed: boolean;
  code: "approval_required" | "approval_expired" | null;
  httpStatus: 403 | 409 | null;
  reason: string | null;
}

function toTimestampMs(value: string | number | undefined | null): number {
  if (typeof value === "number") return Number.isFinite(value) ? value : Number.NaN;
  if (typeof value === "string" && value.trim()) return Date.parse(value);
  return Number.NaN;
}

function isNonEmptyString(value: unknown): value is string {
  return typeof value === "string" && value.trim().length > 0;
}

function isValidPolicyVersion(value: unknown): value is number {
  return typeof value === "number" && Number.isInteger(value) && value >= 1;
}

function approvalRequired(reason: string): ScopedApprovalVerifyResult {
  return {
    allowed: false,
    code: "approval_required",
    httpStatus: DELIVERY_GATE_ERROR_HTTP_STATUS.approval_required,
    reason,
  };
}

function approvalExpired(reason: string): ScopedApprovalVerifyResult {
  return {
    allowed: false,
    code: "approval_expired",
    httpStatus: DELIVERY_GATE_ERROR_HTTP_STATUS.approval_expired,
    reason,
  };
}

/**
 * 校验单次消费、强作用域绑定的高危操作审批令牌：
 * - tokenId 必须必填且非空；
 * - 强制绑定 groupId、actorBotId、taskId、policyVersion 与完整 40 位 hex commitSha；
 * - 拒绝空作用域与未知 action；
 * - 任何已消费、pending_reconcile 崩溃待核对态或过期令牌返回 approval_expired / 409。
 */
export function verifyScopedApprovalToken(
  token: ScopedApprovalToken | null | undefined,
  request: ScopedApprovalRequest,
): ScopedApprovalVerifyResult {
  if (!token) {
    return approvalRequired("缺少受控审批令牌。");
  }

  if (!isNonEmptyString(token.tokenId)) {
    return approvalRequired("审批令牌缺少必填且非空的 tokenId。");
  }

  if (
    !isNonEmptyString(token.action)
    || !VALID_SCOPED_APPROVAL_ACTION_SET.has(token.action.trim())
    || !isNonEmptyString(request.action)
    || !VALID_SCOPED_APPROVAL_ACTION_SET.has(request.action.trim())
  ) {
    return approvalRequired("审批令牌或请求包含未知或非法的受控动作 action。");
  }

  if (
    !isNonEmptyString(token.groupId)
    || !isNonEmptyString(token.actorBotId)
    || !isNonEmptyString(token.taskId)
    || !isNonEmptyString(token.repo)
    || !isNonEmptyString(token.branch)
    || !isNonEmptyString(token.env)
    || !isValidPolicyVersion(token.policyVersion)
  ) {
    return approvalRequired("审批令牌缺少必填的绑定字段（groupId/actorBotId/taskId/policyVersion/repo/branch/env）。");
  }

  if (
    !isNonEmptyString(request.groupId)
    || !isNonEmptyString(request.actorBotId)
    || !isNonEmptyString(request.taskId)
    || !isNonEmptyString(request.repo)
    || !isNonEmptyString(request.branch)
    || !isNonEmptyString(request.env)
    || !isValidPolicyVersion(request.policyVersion)
  ) {
    return approvalRequired("审批请求缺少必填的作用域绑定字段。");
  }

  const tokenSha = typeof token.commitSha === "string" ? token.commitSha.trim().toLowerCase() : "";
  const requestSha = typeof request.commitSha === "string" ? request.commitSha.trim().toLowerCase() : "";
  if (!FULL_COMMIT_SHA_RE.test(tokenSha) || !FULL_COMMIT_SHA_RE.test(requestSha)) {
    return approvalRequired("审批令牌与请求均必须绑定完整的 40 位小写 hex commitSha。");
  }

  if (token.status === "pending_reconcile") {
    return approvalExpired("审批令牌处于崩溃待核对态（pending_reconcile），禁止自动重放，需人工核对结果。");
  }

  if (
    token.status === "consumed"
    || (token.consumedAt !== undefined && token.consumedAt !== null && token.consumedAt !== "")
  ) {
    return approvalExpired("审批令牌已被消费（仅限单次使用）。");
  }

  if (token.status === "expired") {
    return approvalExpired("审批令牌已过期。");
  }

  if (token.status !== undefined && token.status !== "active") {
    return approvalExpired(`审批令牌处于不支持的异常状态（${String(token.status)}）。`);
  }

  const nowMs = request.now !== undefined ? toTimestampMs(request.now) : Date.now();
  const expiresMs = toTimestampMs(token.expiresAt);
  if (!Number.isFinite(nowMs) || !Number.isFinite(expiresMs) || expiresMs <= nowMs) {
    return approvalExpired("审批令牌已过期或过期时间无效。");
  }

  if (
    token.groupId.trim() !== request.groupId.trim()
    || token.actorBotId.trim() !== request.actorBotId.trim()
    || token.taskId.trim() !== request.taskId.trim()
    || token.policyVersion !== request.policyVersion
    || token.action.trim() !== request.action.trim()
    || token.repo.trim() !== request.repo.trim()
    || token.branch.trim() !== request.branch.trim()
    || token.env.trim() !== request.env.trim()
    || tokenSha !== requestSha
  ) {
    return approvalRequired(
      "审批令牌绑定作用域（groupId/actorBotId/taskId/policyVersion/action/repo/branch/commitSha/env）与当前操作不匹配。",
    );
  }

  return { allowed: true, code: null, httpStatus: null, reason: null };
}

/**
 * 同步纯函数：校验并单次消费审批令牌（返回新副本，不原地修改入参）。
 */
export function consumeScopedApprovalToken(
  token: ScopedApprovalToken | null | undefined,
  request: ScopedApprovalRequest,
): { result: ScopedApprovalVerifyResult; consumedToken: ScopedApprovalToken | null } {
  const result = verifyScopedApprovalToken(token, request);
  if (!result.allowed || !token) {
    return { result, consumedToken: null };
  }
  const nowMs = request.now !== undefined ? toTimestampMs(request.now) : Date.now();
  return {
    result,
    consumedToken: {
      ...token,
      status: "consumed",
      consumedAt: new Date(nowMs).toISOString(),
    },
  };
}

export interface ScopedApprovalTokenRecord extends ScopedApprovalToken {
  status: ScopedApprovalTokenStatus;
  updatedAt: string;
}

export interface AtomicClaimResult {
  acquired: boolean;
  result: ScopedApprovalVerifyResult;
  token: ScopedApprovalTokenRecord | null;
}

export interface ScopedApprovalTokenStore {
  putToken(token: ScopedApprovalToken): Promise<ScopedApprovalTokenRecord>;
  getToken(tokenId: string): Promise<ScopedApprovalTokenRecord | null>;
  claimTokenAtomic(
    tokenId: string,
    request: ScopedApprovalRequest,
    options?: {
      targetStatus?: "consumed" | "pending_reconcile";
      reconcileReason?: string;
    },
  ): Promise<AtomicClaimResult>;
  finalizeTokenStatus(
    tokenId: string,
    status: "consumed" | "pending_reconcile",
    options?: {
      now?: string | number;
      reconcileReason?: string;
    },
  ): Promise<ScopedApprovalTokenRecord | null>;
}

/** 按持久化文件路径共享进程内串行队列，保证同文件多实例并发调用严格原子互斥。 */
const fileStoreQueues = new Map<string, Promise<unknown>>();

function enqueueByFilePath<T>(filePath: string, task: () => Promise<T>): Promise<T> {
  const key = path.resolve(filePath);
  const prev = fileStoreQueues.get(key) ?? Promise.resolve();
  const next = prev.catch(() => undefined).then(task);
  fileStoreQueues.set(key, next);
  next.finally(() => {
    if (fileStoreQueues.get(key) === next) {
      fileStoreQueues.delete(key);
    }
  }).catch(() => undefined);
  return next;
}

interface PersistedTokenStorePayload {
  schemaVersion: 1;
  tokens: Record<string, ScopedApprovalTokenRecord>;
}

export interface FileScopedApprovalTokenStoreOptions {
  /** 最大持久化记录数上限（默认 2000），防长期运行全量 JSON 无限膨胀。 */
  maxEntries?: number;
  /** 已消费/已过期记录淘汰宽限期（默认 24 小时），宽限期内不淘汰以保留防重放与审计记录。 */
  retentionGraceMs?: number;
  /** 获取跨进程文件互斥锁超时（默认 5000ms）。 */
  lockTimeoutMs?: number;
  /** 陈旧锁回收阈值（默认 30000ms，仅当持有 PID 已退出才回收）。 */
  staleLockMs?: number;
}

const DEFAULT_TOKEN_STORE_MAX_ENTRIES = 2_000;
const DEFAULT_TOKEN_STORE_RETENTION_GRACE_MS = 24 * 60 * 60 * 1000;
const DEFAULT_TOKEN_STORE_LOCK_TIMEOUT_MS = 5_000;
const DEFAULT_TOKEN_STORE_STALE_LOCK_MS = 30_000;

const VALID_TOKEN_STATUS_SET = new Set<ScopedApprovalTokenStatus>([
  "active",
  "consumed",
  "pending_reconcile",
  "expired",
]);

function validateTokenPayloadFields(
  token: unknown,
  options: { requireUpdatedAt: boolean; expectedKey?: string },
): ScopedApprovalTokenRecord {
  if (!token || typeof token !== "object" || Array.isArray(token)) {
    throw new Error(`approval_token_store_corrupted:invalid_record:${options.expectedKey ?? "input"}`);
  }
  const rec = token as Record<string, unknown>;
  const tokenId = typeof rec.tokenId === "string" ? rec.tokenId.trim() : "";
  if (!tokenId || (options.expectedKey !== undefined && tokenId !== options.expectedKey)) {
    throw new Error(`approval_token_store_corrupted:invalid_token_id:${options.expectedKey ?? tokenId}`);
  }
  const action = typeof rec.action === "string" ? rec.action.trim() : "";
  if (!VALID_SCOPED_APPROVAL_ACTION_SET.has(action)) {
    throw new Error(`approval_token_store_corrupted:invalid_action:${tokenId}`);
  }
  if (
    !isNonEmptyString(rec.groupId)
    || !isNonEmptyString(rec.actorBotId)
    || !isNonEmptyString(rec.taskId)
    || !isNonEmptyString(rec.repo)
    || !isNonEmptyString(rec.branch)
    || !isNonEmptyString(rec.env)
    || !isValidPolicyVersion(rec.policyVersion)
  ) {
    throw new Error(`approval_token_store_corrupted:invalid_scope:${tokenId}`);
  }
  const commitSha = typeof rec.commitSha === "string" ? rec.commitSha.trim().toLowerCase() : "";
  if (!FULL_COMMIT_SHA_RE.test(commitSha)) {
    throw new Error(`approval_token_store_corrupted:invalid_commit_sha:${tokenId}`);
  }
  const expiresMs = toTimestampMs(rec.expiresAt as string | number | undefined);
  if (!Number.isFinite(expiresMs)) {
    throw new Error(`approval_token_store_corrupted:invalid_expires_at:${tokenId}`);
  }
  const rawStatus = rec.status === undefined && !options.requireUpdatedAt ? "active" : rec.status;
  if (typeof rawStatus !== "string" || !VALID_TOKEN_STATUS_SET.has(rawStatus as ScopedApprovalTokenStatus)) {
    throw new Error(`approval_token_store_corrupted:invalid_status:${tokenId}`);
  }
  const status = rawStatus as ScopedApprovalTokenStatus;
  if (status === "consumed") {
    const consumedMs = toTimestampMs(rec.consumedAt as string | number | undefined | null);
    if (!Number.isFinite(consumedMs)) {
      throw new Error(`approval_token_store_corrupted:invalid_consumed_at:${tokenId}`);
    }
  }
  if (options.requireUpdatedAt && !isNonEmptyString(rec.updatedAt)) {
    throw new Error(`approval_token_store_corrupted:invalid_updated_at:${tokenId}`);
  }
  return {
    tokenId,
    groupId: rec.groupId.trim(),
    actorBotId: rec.actorBotId.trim(),
    taskId: rec.taskId.trim(),
    policyVersion: rec.policyVersion,
    action: action as ScopedApprovalAction,
    repo: rec.repo.trim(),
    branch: rec.branch.trim(),
    commitSha,
    env: rec.env.trim(),
    expiresAt: rec.expiresAt as string | number,
    status,
    consumedAt: (rec.consumedAt as string | number | null | undefined) ?? null,
    reconcileReason: typeof rec.reconcileReason === "string" ? rec.reconcileReason : null,
    updatedAt: isNonEmptyString(rec.updatedAt) ? rec.updatedAt.trim() : new Date().toISOString(),
  };
}

function isProcessAlive(pid: number): boolean {
  if (!Number.isInteger(pid) || pid <= 0) return false;
  try {
    process.kill(pid, 0);
    return true;
  } catch (error) {
    return (error as NodeJS.ErrnoException)?.code === "EPERM";
  }
}

function sleepMs(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

/**
 * 可持久化的文件系统原子审批令牌存储适配器：
 * - 双层互斥：进程内同文件队列 + OS 级 `O_CREAT|O_EXCL`（`wx`）跨进程文件互斥锁 + 临时文件原子 rename 写盘，
 *   确保同进程 Promise.all 与多进程并发竞争同一 tokenId 均最多只有 1 次成功；
 * - 损坏文件严格 fail-closed（仅 ENOENT 返回空表），绝不静默清空已消费/待核对历史记录；
 * - 容量上限与安全淘汰（绝不淘汰未过期、active 或 pending_reconcile 记录），严格收紧状态机迁移。
 */
export class FileScopedApprovalTokenStore implements ScopedApprovalTokenStore {
  private readonly filePath: string;
  private readonly lockPath: string;
  private readonly maxEntries: number;
  private readonly retentionGraceMs: number;
  private readonly lockTimeoutMs: number;
  private readonly staleLockMs: number;

  constructor(filePath: string, options: FileScopedApprovalTokenStoreOptions = {}) {
    this.filePath = path.resolve(filePath);
    this.lockPath = `${this.filePath}.lock`;
    this.maxEntries = Math.max(1, Math.floor(options.maxEntries ?? DEFAULT_TOKEN_STORE_MAX_ENTRIES));
    this.retentionGraceMs = Math.max(0, Math.floor(options.retentionGraceMs ?? DEFAULT_TOKEN_STORE_RETENTION_GRACE_MS));
    this.lockTimeoutMs = Math.max(100, Math.floor(options.lockTimeoutMs ?? DEFAULT_TOKEN_STORE_LOCK_TIMEOUT_MS));
    this.staleLockMs = Math.max(1_000, Math.floor(options.staleLockMs ?? DEFAULT_TOKEN_STORE_STALE_LOCK_MS));
  }

  /**
   * 零竞态陈旧锁回收：
   * 通过独立独占回收锁（`${lockPath}.reclaim`）串行化回收临界区，
   * 拿锁后 double-check 主锁的 inode / mtime / owner / 死 PID 未变化，再以原子 rename 移走旧锁，
   * 彻底消除多进程并发 unlink 误删新持有者锁的 TOCTOU 竞态。
   */
  private async tryReclaimStaleLock(): Promise<boolean> {
    const statBefore = await fs.promises.stat(this.lockPath).catch(() => null);
    if (!statBefore || Date.now() - statBefore.mtimeMs < this.staleLockMs) {
      return false;
    }
    const rawBefore = await fs.promises.readFile(this.lockPath, "utf8").catch(() => "");
    let parsedBefore: { pid?: number; owner?: string } | null = null;
    try {
      parsedBefore = rawBefore ? (JSON.parse(rawBefore) as { pid?: number; owner?: string }) : null;
    } catch {
      return false;
    }
    if (!parsedBefore || typeof parsedBefore.pid !== "number" || isProcessAlive(parsedBefore.pid)) {
      return false;
    }

    const reclaimLockPath = `${this.lockPath}.reclaim`;
    const reclaimOwner = `${process.pid}:${randomUUID()}`;
    let acquiredReclaim = false;
    try {
      const handle = await fs.promises.open(reclaimLockPath, "wx", 0o600);
      try {
        await handle.writeFile(
          JSON.stringify({ pid: process.pid, owner: reclaimOwner, acquiredAt: Date.now() }),
          "utf8",
        );
      } finally {
        await handle.close();
      }
      acquiredReclaim = true;
    } catch (error) {
      if ((error as NodeJS.ErrnoException)?.code === "EEXIST") {
        // 严禁按旧读结果自动移除 .reclaim 锁（消除二级并发竞态与误移活锁风险）：
        // 若残留回收锁已超 staleLockMs 且持有进程已死（或内容损坏），立即告警并 fail-closed 拒绝继续执行。
        const rStat = await fs.promises.stat(reclaimLockPath).catch(() => null);
        if (rStat && Date.now() - rStat.mtimeMs >= this.staleLockMs) {
          const rRaw = await fs.promises.readFile(reclaimLockPath, "utf8").catch(() => "");
          let rParsed: { pid?: number; owner?: string } | null = null;
          try {
            rParsed = rRaw ? (JSON.parse(rRaw) as { pid?: number; owner?: string }) : null;
          } catch {
            rParsed = null;
          }
          const reclaimHolderDead =
            !rParsed || typeof rParsed.pid !== "number" || !isProcessAlive(rParsed.pid);
          if (reclaimHolderDead) {
            console.warn(
              "[botgroup-approval-lock-stale-reclaim]",
              JSON.stringify({
                lockPath: this.lockPath,
                reclaimLockPath,
                stalePid: rParsed?.pid ?? null,
                staleOwner: rParsed?.owner ?? null,
              }),
            );
            throw new Error(`approval_token_store_stale_reclaim_lock:${reclaimLockPath}`);
          }
        }
        return false;
      }
      throw error;
    }

    try {
      const statNow = await fs.promises.stat(this.lockPath).catch(() => null);
      if (
        !statNow
        || statNow.ino !== statBefore.ino
        || statNow.mtimeMs !== statBefore.mtimeMs
        || Date.now() - statNow.mtimeMs < this.staleLockMs
      ) {
        return false;
      }
      const rawNow = await fs.promises.readFile(this.lockPath, "utf8").catch(() => "");
      let parsedNow: { pid?: number; owner?: string } | null = null;
      try {
        parsedNow = rawNow ? (JSON.parse(rawNow) as { pid?: number; owner?: string }) : null;
      } catch {
        return false;
      }
      if (
        !parsedNow
        || parsedNow.owner !== parsedBefore.owner
        || parsedNow.pid !== parsedBefore.pid
        || typeof parsedNow.pid !== "number"
        || isProcessAlive(parsedNow.pid)
      ) {
        return false;
      }
      const retiredPath = `${this.lockPath}.retired.${process.pid}.${randomUUID()}`;
      await fs.promises.rename(this.lockPath, retiredPath).catch(() => undefined);
      await fs.promises.unlink(retiredPath).catch(() => undefined);
      return true;
    } finally {
      if (acquiredReclaim) {
        try {
          const rRaw = await fs.promises.readFile(reclaimLockPath, "utf8");
          const rParsed = JSON.parse(rRaw) as { owner?: string };
          if (rParsed.owner === reclaimOwner) {
            await fs.promises.unlink(reclaimLockPath).catch(() => undefined);
          }
        } catch {
          // ignore
        }
      }
    }
  }

  private async withCrossProcessLock<T>(task: () => Promise<T>): Promise<T> {
    return enqueueByFilePath(this.filePath, async () => {
      const dir = path.dirname(this.filePath);
      await fs.promises.mkdir(dir, { recursive: true, mode: 0o700 });
      const lockOwner = `${process.pid}:${randomUUID()}`;
      const deadline = Date.now() + this.lockTimeoutMs;

      while (true) {
        try {
          const handle = await fs.promises.open(this.lockPath, "wx", 0o600);
          try {
            await handle.writeFile(
              JSON.stringify({ pid: process.pid, owner: lockOwner, acquiredAt: Date.now() }),
              "utf8",
            );
          } finally {
            await handle.close();
          }
          break;
        } catch (error) {
          if ((error as NodeJS.ErrnoException)?.code !== "EEXIST") {
            throw error;
          }
          const reclaimed = await this.tryReclaimStaleLock();
          if (reclaimed) {
            continue;
          }
          if (Date.now() >= deadline) {
            throw new Error(`approval_token_store_lock_timeout:${this.filePath}`);
          }
          await sleepMs(5 + Math.floor(Math.random() * 15));
        }
      }

      try {
        return await task();
      } finally {
        try {
          const rawLock = await fs.promises.readFile(this.lockPath, "utf8");
          const parsedLock = JSON.parse(rawLock) as { owner?: string };
          if (parsedLock.owner === lockOwner) {
            await fs.promises.unlink(this.lockPath).catch(() => undefined);
          }
        } catch {
          // 忽略已被清理的锁文件
        }
      }
    });
  }

  private async readStoreUnlocked(): Promise<PersistedTokenStorePayload> {
    let raw: string;
    try {
      raw = await fs.promises.readFile(this.filePath, "utf8");
    } catch (error) {
      if ((error as NodeJS.ErrnoException)?.code === "ENOENT") {
        return { schemaVersion: 1, tokens: {} };
      }
      throw error;
    }

    let parsed: unknown;
    try {
      parsed = JSON.parse(raw);
    } catch {
      throw new Error("approval_token_store_corrupted:invalid_json");
    }
    if (
      !parsed
      || typeof parsed !== "object"
      || Array.isArray(parsed)
      || (parsed as { schemaVersion?: unknown }).schemaVersion !== 1
      || !(parsed as { tokens?: unknown }).tokens
      || typeof (parsed as { tokens?: unknown }).tokens !== "object"
      || Array.isArray((parsed as { tokens?: unknown }).tokens)
    ) {
      // 损坏文件严格 fail-closed，绝不静默清空历史已消费/待核对令牌造成重放漏洞
      throw new Error("approval_token_store_corrupted:invalid_schema");
    }
    const rawTokens = (parsed as { tokens: Record<string, unknown> }).tokens;
    const validatedTokens: Record<string, ScopedApprovalTokenRecord> = {};
    for (const [key, item] of Object.entries(rawTokens)) {
      // 逐条校验持久化记录完整性，任一条记录遭篡改或字段缺失一律 fail-closed
      validatedTokens[key] = validateTokenPayloadFields(item, {
        requireUpdatedAt: true,
        expectedKey: key,
      });
    }
    return {
      schemaVersion: 1,
      tokens: validatedTokens,
    };
  }

  private async writeStoreUnlocked(payload: PersistedTokenStorePayload): Promise<void> {
    const dir = path.dirname(this.filePath);
    await fs.promises.mkdir(dir, { recursive: true, mode: 0o700 });
    const tmpPath = `${this.filePath}.${process.pid}.${randomUUID()}.tmp`;
    try {
      await fs.promises.writeFile(tmpPath, JSON.stringify(payload, null, 2), {
        encoding: "utf8",
        mode: 0o600,
      });
      await fs.promises.rename(tmpPath, this.filePath);
    } catch (error) {
      await fs.promises.unlink(tmpPath).catch(() => undefined);
      throw error;
    }
  }

  /**
   * 安全淘汰过期且已终态（consumed/expired）的陈旧记录以控制磁盘与序列化规模边界；
   * 绝不淘汰未过宽限期、active 或 pending_reconcile 记录。
   */
  private pruneExpiredTerminalEntries(
    tokens: Record<string, ScopedApprovalTokenRecord>,
    nowMs: number,
  ): void {
    const keys = Object.keys(tokens);
    if (keys.length < this.maxEntries) return;

    const evictable: Array<{ key: string; expiresMs: number }> = [];
    for (const key of keys) {
      const rec = tokens[key]!;
      if (rec.status !== "consumed" && rec.status !== "expired") continue;
      const expiresMs = toTimestampMs(rec.expiresAt);
      if (Number.isFinite(expiresMs) && expiresMs + this.retentionGraceMs <= nowMs) {
        evictable.push({ key, expiresMs });
      }
    }
    evictable.sort((a, b) => a.expiresMs - b.expiresMs);
    for (const item of evictable) {
      if (Object.keys(tokens).length < this.maxEntries) break;
      delete tokens[item.key];
    }
  }

  async putToken(token: ScopedApprovalToken): Promise<ScopedApprovalTokenRecord> {
    if (!isNonEmptyString(token?.tokenId)) {
      throw new Error("approval_token_id_required");
    }
    const cleanId = token.tokenId.trim();
    const validatedInput = validateTokenPayloadFields(
      { ...token, tokenId: cleanId },
      { requireUpdatedAt: false, expectedKey: cleanId },
    );
    return this.withCrossProcessLock(async () => {
      const data = await this.readStoreUnlocked();
      if (data.tokens[cleanId]) {
        // 严禁覆盖已有 tokenId（尤其是已消费/待核对记录）制造重放漏洞
        throw new Error(`approval_token_already_exists:${cleanId}`);
      }
      const nowMs = Date.now();
      this.pruneExpiredTerminalEntries(data.tokens, nowMs);
      if (Object.keys(data.tokens).length >= this.maxEntries) {
        throw new Error(`approval_token_store_capacity_exceeded:${this.maxEntries}`);
      }
      const nowIso = new Date(nowMs).toISOString();
      const record: ScopedApprovalTokenRecord = {
        ...validatedInput,
        updatedAt: nowIso,
      };
      data.tokens[cleanId] = record;
      await this.writeStoreUnlocked(data);
      return { ...record };
    });
  }

  async getToken(tokenId: string): Promise<ScopedApprovalTokenRecord | null> {
    if (!isNonEmptyString(tokenId)) return null;
    const cleanId = tokenId.trim();
    return this.withCrossProcessLock(async () => {
      const data = await this.readStoreUnlocked();
      const rec = data.tokens[cleanId];
      return rec ? { ...rec } : null;
    });
  }

  async claimTokenAtomic(
    tokenId: string,
    request: ScopedApprovalRequest,
    options: {
      targetStatus?: "consumed" | "pending_reconcile";
      reconcileReason?: string;
    } = {},
  ): Promise<AtomicClaimResult> {
    if (!isNonEmptyString(tokenId)) {
      return {
        acquired: false,
        result: approvalRequired("缺少必填且非空的 tokenId。"),
        token: null,
      };
    }
    const cleanId = tokenId.trim();
    return this.withCrossProcessLock(async () => {
      const data = await this.readStoreUnlocked();
      const current = data.tokens[cleanId] ?? null;
      const result = verifyScopedApprovalToken(current, request);
      if (!result.allowed || !current) {
        return {
          acquired: false,
          result,
          token: current ? { ...current } : null,
        };
      }

      const nowMs = request.now !== undefined ? toTimestampMs(request.now) : Date.now();
      const nowIso = new Date(nowMs).toISOString();
      const targetStatus = options.targetStatus ?? "consumed";
      const updated: ScopedApprovalTokenRecord = {
        ...current,
        status: targetStatus,
        consumedAt: nowIso,
        ...(targetStatus === "pending_reconcile"
          ? { reconcileReason: options.reconcileReason?.trim() || "in_flight" }
          : { reconcileReason: null }),
        updatedAt: nowIso,
      };
      data.tokens[cleanId] = updated;
      await this.writeStoreUnlocked(data);
      return {
        acquired: true,
        result,
        token: { ...updated },
      };
    });
  }

  async finalizeTokenStatus(
    tokenId: string,
    status: "consumed" | "pending_reconcile",
    options: {
      now?: string | number;
      reconcileReason?: string;
    } = {},
  ): Promise<ScopedApprovalTokenRecord | null> {
    if (!isNonEmptyString(tokenId)) return null;
    const cleanId = tokenId.trim();
    return this.withCrossProcessLock(async () => {
      const data = await this.readStoreUnlocked();
      const current = data.tokens[cleanId];
      if (!current) return null;
      // 严格状态机约束：已终态 consumed 不可再篡改；仅允许从 pending_reconcile 推进，禁止 active/expired 直接跳变
      if (current.status === "consumed") {
        return { ...current };
      }
      if (current.status !== "pending_reconcile") {
        throw new Error(`approval_token_invalid_transition:${current.status}->${status}`);
      }
      const nowMs = options.now !== undefined ? toTimestampMs(options.now) : Date.now();
      const nowIso = new Date(Number.isFinite(nowMs) ? nowMs : Date.now()).toISOString();
      const updated: ScopedApprovalTokenRecord = {
        ...current,
        status,
        consumedAt: current.consumedAt ?? nowIso,
        reconcileReason: status === "pending_reconcile"
          ? (options.reconcileReason?.trim() || current.reconcileReason || "crash_or_execution_failed")
          : null,
        updatedAt: nowIso,
      };
      data.tokens[cleanId] = updated;
      await this.writeStoreUnlocked(data);
      return { ...updated };
    });
  }
}

export interface AtomicConsumeOutcome<T = void> {
  acquired: boolean;
  result: ScopedApprovalVerifyResult;
  token: ScopedApprovalTokenRecord | null;
  executionResult?: T;
  executionError?: unknown;
}

/**
 * 可持久化原子条件消费审批令牌：
 * - 无 execute 回调时：原子将 active -> consumed，并发调用同一 tokenId 仅 1 次返回 acquired=true；
 * - 有 execute 回调时：采用两阶段崩溃防护协议，先原子落盘 pending_reconcile 再执行高危操作；
 *   执行成功推进为 consumed；若执行抛错或进程中途崩溃，令牌保持 pending_reconcile 且严禁自动重放。
 */
export async function consumeScopedApprovalTokenAtomic<T = void>(
  store: ScopedApprovalTokenStore,
  tokenId: string,
  request: ScopedApprovalRequest,
  options: {
    execute?: () => Promise<T> | T;
    reconcileReason?: string;
  } = {},
): Promise<AtomicConsumeOutcome<T>> {
  if (!options.execute) {
    const claimed = await store.claimTokenAtomic(tokenId, request, {
      targetStatus: "consumed",
    });
    return {
      acquired: claimed.acquired,
      result: claimed.result,
      token: claimed.token,
    };
  }

  const claimed = await store.claimTokenAtomic(tokenId, request, {
    targetStatus: "pending_reconcile",
    reconcileReason: options.reconcileReason ?? "in_flight",
  });
  if (!claimed.acquired) {
    return {
      acquired: false,
      result: claimed.result,
      token: claimed.token,
    };
  }

  try {
    const executionResult = await options.execute();
    const finalized = await store.finalizeTokenStatus(tokenId, "consumed", {
      now: request.now,
    });
    return {
      acquired: true,
      result: claimed.result,
      token: finalized ?? claimed.token,
      executionResult,
    };
  } catch (error) {
    const reason = error instanceof Error ? error.message.slice(0, 200) : "execution_failed";
    const reconciled = await store.finalizeTokenStatus(tokenId, "pending_reconcile", {
      now: request.now,
      reconcileReason: reason,
    });
    return {
      acquired: true,
      result: claimed.result,
      token: reconciled ?? claimed.token,
      executionError: error,
    };
  }
}
