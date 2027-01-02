import type {
  AssembledMemoryIncludedItem,
  AssembledMemoryOmittedItem,
  AssembleMemoryPromptResult,
  MemoryHit,
} from "./memory-bridge-types.js";
import type { InjectionEvaluationDecision } from "./memory-injection-ledger.js";
import type {
  MemoryPromptItemCategory,
  MemoryPromptRepresentation,
} from "./memory-governance-types.js";

const DEFAULT_MAX_TOTAL_CHARS = 2_400; // ≈ 900 tokens 常规软预算上限
const DEFAULT_HARD_MAX_CHARS = 4_800; // 置顶/强制规则软硬预算分离后的默认硬上限
const MIN_RELEVANT_GUARANTEE_CHARS = 560; // 软预算超限但未触硬上限时的语义召回保底槽
const MAX_REPO_MAP_CHARS = 950; // ≈ 350 tokens
const MIN_REPO_MAP_BODY_CHARS = 60;
const HITS_SECTION_HEADER = "### 关联记忆指针（L0/L1）";
const REPO_MAP_SECTION_HEADER = "### 项目结构索引（L0 Repo Map）";
const TOOL_HINT_TEXT =
  "提示：以上仅含 L0/L1 摘要指针；如需 L2 完整细节请调用 `memory_read(uri)`，查模块符号请调用 `repo_map(focusPath?)`，沉淀经验请调用 `memory_propose`，禁止全仓盲扫。";
const PAUSE_NOTICE_PREFIX =
  "⚠️ 硬预算上限不足，以下强制规则未能完整注入，受影响操作请暂停并说明缺少的规则：";

export const MEMORY_TOKEN_ESTIMATOR_ID = "utf8_bytes_div_3_ceil_v1";

export function estimateMemoryTokens(text: string): number {
  if (!text) return 0;
  return Math.ceil(Buffer.byteLength(text, "utf8") / 3);
}

const NEGATIVE_OR_CONSTRAINT_RE =
  /(?:禁止|严禁|不得|不可|不要|切勿|不能|必须|务必|严防|避免|免于|仅允许|只能|must\s+not|never|do\s+not|don't|forbid|avoid|required|must\b)/i;
const INLINE_URI_RE = /(?:viking|https?):\/\/\S+/i;

function splitClausesSafe(text: string): string[] {
  const parts = text.split(/(?<=[。！？；\n])|(?<=\.)(?=\s|$)/u);
  return parts.map((p) => p.trim()).filter(Boolean);
}

function charLength(text: string): number {
  return [...text].length;
}

function sliceCharsSafe(text: string, maxChars: number): string {
  if (maxChars <= 0) return "";
  const chars = [...text];
  if (chars.length <= maxChars) return text;
  if (maxChars === 1) return chars[0] ?? "";
  return `${chars.slice(0, maxChars - 1).join("")}…`;
}

/**
 * 在不切断 URI 与否定/强制约束子句的前提下生成精简摘要。
 * 若单句本身含 URI 或否定条件且无法在 maxChars 内完整保留，则返回 null，交由上层保留全文或降级为完整指针。
 */
export function summarizePreservingConstraints(rawText: string, maxChars: number): string | null {
  const cleaned = rawText.replace(/\s+/g, " ").trim();
  if (!cleaned) return "";
  if (charLength(cleaned) <= maxChars) return cleaned;

  const clauses = splitClausesSafe(cleaned);
  if (clauses.length > 1) {
    const selectedIndices = new Set<number>();
    let used = 0;

    const tryPushClause = (idx: number): boolean => {
      if (selectedIndices.has(idx)) return true;
      const clause = clauses[idx];
      if (!clause) return false;
      const sep = selectedIndices.size > 0 ? 1 : 0;
      if (used + sep + charLength(clause) > maxChars) return false;
      selectedIndices.add(idx);
      used += sep + charLength(clause);
      return true;
    };

    const constraintIndexes = new Set<number>();
    clauses.forEach((c, idx) => {
      if (NEGATIVE_OR_CONSTRAINT_RE.test(c)) {
        constraintIndexes.add(idx);
      }
    });

    // 先保留全部可完整容纳的否定/强制约束句，确保约束不被裁掉；再按顺序补入首句与其余说明句。
    if (constraintIndexes.size > 0) {
      if (!constraintIndexes.has(0) && clauses[0]) {
        const firstConstraintIdx = [...constraintIndexes][0]!;
        const firstConstraint = clauses[firstConstraintIdx]!;
        const leadPlusConstraintLen = charLength(clauses[0]) + 1 + charLength(firstConstraint);
        if (leadPlusConstraintLen <= maxChars) {
          tryPushClause(0);
        }
      }
      for (const idx of constraintIndexes) {
        tryPushClause(idx);
      }
      for (let idx = 0; idx < clauses.length; idx += 1) {
        if (selectedIndices.has(idx)) continue;
        tryPushClause(idx);
      }
      if (selectedIndices.size > 0) {
        // 恢复原句序以保持可读性
        const ordered = clauses.filter((_, idx) => selectedIndices.has(idx));
        return ordered.join(" ");
      }
      return null;
    }

    for (let idx = 0; idx < clauses.length; idx += 1) {
      if (!tryPushClause(idx)) break;
    }
    if (selectedIndices.size > 0) {
      return clauses.filter((_, idx) => selectedIndices.has(idx)).join(" ");
    }
  }

  // 单句超长：含否定条件或内联 URI 时严禁中途劈断
  if (NEGATIVE_OR_CONSTRAINT_RE.test(cleaned) || INLINE_URI_RE.test(cleaned)) {
    return null;
  }
  return sliceCharsSafe(cleaned, maxChars);
}

function sliceLinesWithinBudget(rawText: string, maxChars: number): string {
  const trimmed = rawText.trim();
  if (!trimmed || maxChars <= 0) return "";
  if (trimmed.length <= maxChars) return trimmed;
  const lines = trimmed.split(/\r?\n/);
  const kept: string[] = [];
  let used = 0;
  for (const line of lines) {
    const sep = kept.length > 0 ? 1 : 0;
    if (used + sep + line.length > maxChars) break;
    kept.push(line);
    used += sep + line.length;
  }
  return kept.join("\n").trim();
}

function classifyHitCategory(hit: MemoryHit): MemoryPromptItemCategory {
  if (hit.categoryHint) return hit.categoryHint;
  if (hit.mandatory === true || hit.tier === "L3_CONSTITUTION" || Boolean(hit.pinned)) {
    return "mandatory_rule";
  }
  if (
    hit.scope === "bot_project"
    || hit.scope === "bot_global"
    || hit.kind === "experience"
    || hit.kind === "preference"
    || hit.kind === "convention"
  ) {
    return "member_experience";
  }
  return "relevant_conclusion";
}

function formatHitHeader(hit: MemoryHit): string {
  const pinnedTag = hit.pinned ? "[置顶] " : "";
  const statusTag = hit.status === "stale"
    ? `[可能过期${hit.staleReason ? `: ${hit.staleReason}` : ""}] `
    : hit.status === "superseded"
      ? "[已替代] "
      : "";
  return `- ${pinnedTag}${statusTag}[${hit.scope}] **${hit.title}** (\`${hit.uri}\`)`;
}

interface RenderedCandidate {
  line: string;
  sentAbstract: string;
  representation: MemoryPromptRepresentation;
}

function renderHitCandidate(
  hit: MemoryHit,
  category: MemoryPromptItemCategory,
  representation: MemoryPromptRepresentation,
  fullAbstractMaxChars: number,
  shortAbstractMaxChars: number,
): RenderedCandidate | null {
  const header = formatHitHeader(hit);
  if (representation === "pointer") {
    return {
      line: header,
      sentAbstract: "",
      representation: "pointer",
    };
  }

  const body = (hit.abstract || hit.overview || "").replace(/\s+/g, " ").trim();
  const pathHint = hit.relatedPaths && hit.relatedPaths.length > 0
    ? ` | 关联路径: ${hit.relatedPaths.slice(0, 3).join(", ")}`
    : "";

  if (category === "mandatory_rule") {
    // 强制规则严禁截断正文或 URI
    return {
      line: body ? `${header}${pathHint}\n  ${body}` : `${header}${pathHint}`,
      sentAbstract: body,
      representation: "full_abstract",
    };
  }

  if (representation === "full_abstract") {
    const snippet = summarizePreservingConstraints(body, fullAbstractMaxChars);
    if (snippet === null) {
      // 若完整保留原摘要仍明显可控（例如仅略超默认摘要窗的含否定条件结论），允许完整保留而不劈断
      if (charLength(body) <= Math.max(fullAbstractMaxChars, 360)) {
        return {
          line: body ? `${header}${pathHint}\n  ${body}` : `${header}${pathHint}`,
          sentAbstract: body,
          representation: "full_abstract",
        };
      }
      return null;
    }
    return {
      line: snippet ? `${header}${pathHint}\n  ${snippet}` : `${header}${pathHint}`,
      sentAbstract: snippet,
      representation: "full_abstract",
    };
  }

  const shortSnippet = summarizePreservingConstraints(body, shortAbstractMaxChars);
  if (shortSnippet === null || !shortSnippet) {
    return null;
  }
  return {
    line: `${header}\n  ${shortSnippet}`,
    sentAbstract: shortSnippet,
    representation: "short_abstract",
  };
}

function buildComposedPrompt(parts: {
  repoMapBlock?: string;
  hitLines: string[];
  pauseBlock?: string;
  toolHint?: string;
}): string {
  const sections: string[] = [];
  if (parts.repoMapBlock) sections.push(parts.repoMapBlock);
  if (parts.hitLines.length > 0) {
    sections.push(`${HITS_SECTION_HEADER}\n${parts.hitLines.join("\n")}`);
  }
  if (parts.pauseBlock) sections.push(parts.pauseBlock);
  if (sections.length === 0) return "";
  if (parts.toolHint) sections.push(parts.toolHint);
  return sections.join("\n\n");
}

function buildPauseNotice(missingRules: AssembledMemoryOmittedItem[], maxChars: number): string {
  if (missingRules.length === 0 || maxChars <= 0) return "";
  if (PAUSE_NOTICE_PREFIX.length >= maxChars) {
    return sliceCharsSafe(PAUSE_NOTICE_PREFIX, maxChars);
  }
  const labels: string[] = [];
  let used = PAUSE_NOTICE_PREFIX.length;
  for (const rule of missingRules) {
    const itemLabel = `${rule.title} (${rule.uri})`;
    const sep = labels.length > 0 ? "；" : "";
    if (used + sep.length + itemLabel.length <= maxChars) {
      labels.push(itemLabel);
      used += sep.length + itemLabel.length;
    } else if (used + sep.length + rule.title.length <= maxChars) {
      labels.push(rule.title);
      used += sep.length + rule.title.length;
    } else {
      break;
    }
  }
  if (labels.length === 0) {
    return `${PAUSE_NOTICE_PREFIX.slice(0, Math.max(0, maxChars - 12))}缺 ${missingRules.length} 条`;
  }
  const omittedMore = missingRules.length - labels.length;
  const suffix = omittedMore > 0 ? ` 等 ${missingRules.length} 条` : "";
  const full = `${PAUSE_NOTICE_PREFIX}${labels.join("；")}${suffix}`;
  return full.length <= maxChars ? full : `${PAUSE_NOTICE_PREFIX}${labels.join("；")}`;
}

export interface RenderedMemoryHitCandidate {
  line: string;
  sentAbstract: string;
  representation: MemoryPromptRepresentation;
}

export type AssembleDedupeEvaluator = (input: {
  hit: MemoryHit;
  category: MemoryPromptItemCategory;
  rendered: RenderedMemoryHitCandidate;
}) => InjectionEvaluationDecision;

export interface AssembleMemoryPromptInput {
  repoMapIndex?: string;
  compactRepoMap?: boolean;
  hits: MemoryHit[];
  includeToolHint?: boolean;
  suppressToolHint?: boolean;
  supportsMemoryTools?: boolean;
  maxChars?: number;
  hardMaxChars?: number;
  snippetMaxChars?: number;
  dedupeEvaluator?: AssembleDedupeEvaluator;
}

/**
 * L0/L1 结构化预算上下文组装器：
 * - 分配顺序：强制规则 -> 预留 1~2 条直接相关结论 -> 成员经验 -> 可选 Repo Map；
 * - 超限优先降级为安全短摘要/完整指针再跳过，继续评估后续更小条目；
 * - 严禁切断 URI、否定条件或强制规则；强制规则超出硬上限时标记 pauseRequired。
 */
export function assembleMemoryPromptContextStructured(
  input: AssembleMemoryPromptInput,
): AssembleMemoryPromptResult {
  const softBudget = Math.max(400, input.maxChars ?? DEFAULT_MAX_TOTAL_CHARS);
  const hardBudget = Math.max(
    softBudget,
    input.hardMaxChars ?? Math.max(softBudget, DEFAULT_HARD_MAX_CHARS),
  );
  const toolHint = input.includeToolHint !== false && !input.suppressToolHint ? TOOL_HINT_TEXT : "";
  const supportsTools = input.supportsMemoryTools ?? (input.includeToolHint !== false);
  const fullAbstractMaxChars = Math.max(120, input.snippetMaxChars ?? (supportsTools ? 220 : 360));
  const shortAbstractMaxChars = supportsTools ? 120 : 160;

  // 1. 按 URI 去重并归类
  const deduped: Array<{ hit: MemoryHit; category: MemoryPromptItemCategory }> = [];
  const seenUris = new Set<string>();
  const omitted: AssembledMemoryOmittedItem[] = [];

  for (const hit of input.hits) {
    const key = hit.uri.trim();
    const category = classifyHitCategory(hit);
    if (seenUris.has(key)) {
      omitted.push({
        ...(hit.id ? { id: hit.id } : {}),
        uri: hit.uri,
        ...(hit.version !== undefined ? { version: hit.version } : {}),
        title: hit.title,
        scope: hit.scope,
        category,
        mandatory: category === "mandatory_rule",
        reason: "duplicate",
      });
      continue;
    }
    seenUris.add(key);
    deduped.push({ hit, category });
  }

  const mandatoryItems = deduped.filter((item) => item.category === "mandatory_rule" && !item.hit.pointerOnly);
  const pointerOnlyItems = deduped.filter((item) => Boolean(item.hit.pointerOnly));
  const relevantItems = deduped.filter((item) => item.category === "relevant_conclusion" && !item.hit.pointerOnly);
  const memberItems = deduped.filter((item) => item.category === "member_experience" && !item.hit.pointerOnly);

  const included: AssembledMemoryIncludedItem[] = [];
  const hitLines: string[] = [];
  const missingMandatoryRules: AssembledMemoryOmittedItem[] = [];
  let pauseRequired = false;
  let softBudgetExceeded = false;
  let pauseBlock: string | undefined;

  const toIncluded = (
    hit: MemoryHit,
    category: MemoryPromptItemCategory,
    rendered: RenderedCandidate,
  ): AssembledMemoryIncludedItem => ({
    ...(hit.id ? { id: hit.id } : {}),
    uri: hit.uri,
    ...(hit.version !== undefined ? { version: hit.version } : {}),
    title: hit.title,
    scope: hit.scope,
    status: hit.status,
    pinned: Boolean(hit.pinned),
    category,
    representation: rendered.representation,
    sentAbstract: rendered.sentAbstract,
    ...(hit.staleReason ? { staleReason: hit.staleReason } : {}),
  });

  const toOmitted = (
    hit: MemoryHit,
    category: MemoryPromptItemCategory,
    reason: AssembledMemoryOmittedItem["reason"],
  ): AssembledMemoryOmittedItem => ({
    ...(hit.id ? { id: hit.id } : {}),
    uri: hit.uri,
    ...(hit.version !== undefined ? { version: hit.version } : {}),
    title: hit.title,
    scope: hit.scope,
    category,
    mandatory: category === "mandatory_rule",
    reason,
  });

  const canFitLines = (
    candidateLines: string[],
    budgetLimit: number,
    extraPauseReserved = 0,
  ): boolean => {
    if (candidateLines.length === 0) return extraPauseReserved <= budgetLimit;
    const text = buildComposedPrompt({ hitLines: candidateLines, toolHint });
    const pauseAdd = extraPauseReserved > 0 ? 2 + extraPauseReserved : 0;
    return text.length + pauseAdd <= budgetLimit;
  };

  // Phase 1: 强制规则（严禁截断；仅当未分类旧置顶项与语义结论保底槽冲突时，先将旧置顶项降级为完整指针）
  if (mandatoryItems.length > 0) {
    const isStrictMandatory = (hit: MemoryHit): boolean =>
      hit.mandatory === true || hit.tier === "L3_CONSTITUTION" || Boolean(hit.applicability);

    const renderedMandatory = mandatoryItems.map((item) => {
      const baseRendered = renderHitCandidate(
        item.hit,
        item.category,
        "full_abstract",
        fullAbstractMaxChars,
        shortAbstractMaxChars,
      )!;
      const strict = isStrictMandatory(item.hit);
      if (input.dedupeEvaluator && strict) {
        const decision = input.dedupeEvaluator({
          hit: item.hit,
          category: item.category,
          rendered: baseRendered,
        });
        if (decision === "uri_anchor") {
          return {
            ...item,
            strict,
            rendered: { line: "- [强制规则] " + item.hit.uri, sentAbstract: "", representation: "pointer" as const },
          };
        }
        if (decision === "downgrade_anchor") {
          return {
            ...item,
            strict,
            rendered: renderHitCandidate(
              item.hit,
              item.category,
              "pointer",
              fullAbstractMaxChars,
              shortAbstractMaxChars,
            )!,
          };
        }
      }
      return {
        ...item,
        strict,
        rendered: baseRendered,
      };
    });

    // 预估 1~2 条直接相关结论的最小保底开销（short_abstract 或 full_abstract）
    const reservedRelevantSlice = relevantItems.slice(0, 2);
    let minRelevantReserve = 0;
    if (reservedRelevantSlice.length > 0) {
      const sampleLines = reservedRelevantSlice
        .map((r) =>
          renderHitCandidate(r.hit, r.category, "short_abstract", fullAbstractMaxChars, shortAbstractMaxChars)
          ?? renderHitCandidate(r.hit, r.category, "full_abstract", fullAbstractMaxChars, shortAbstractMaxChars),
        )
        .filter((x): x is RenderedCandidate => Boolean(x))
        .map((x) => x.line);
      if (sampleLines.length > 0) {
        minRelevantReserve = sampleLines.reduce((acc, l) => acc + l.length + 1, 0);
      }
    }

    const fullMandatoryLines = renderedMandatory.map((r) => r.rendered.line);
    const fullMandatoryLen = buildComposedPrompt({ hitLines: fullMandatoryLines, toolHint }).length;
    if (
      minRelevantReserve > 0
      && fullMandatoryLen + minRelevantReserve > softBudget
      && renderedMandatory.some((r) => !r.strict)
    ) {
      // 从末尾的未分类旧置顶项开始降级为 pointer_only，直至为语义保底槽腾出空间
      for (let idx = renderedMandatory.length - 1; idx >= 0; idx -= 1) {
        const currentLen = buildComposedPrompt({
          hitLines: renderedMandatory.map((r) => r.rendered.line),
          toolHint,
        }).length;
        if (currentLen + minRelevantReserve <= softBudget) break;
        const target = renderedMandatory[idx]!;
        if (target.strict) continue;
        target.rendered = renderHitCandidate(
          target.hit,
          target.category,
          "pointer",
          fullAbstractMaxChars,
          shortAbstractMaxChars,
        )!;
      }
    }

    const allMandatoryLines = renderedMandatory.map((r) => r.rendered.line);
    if (canFitLines(allMandatoryLines, hardBudget)) {
      for (const r of renderedMandatory) {
        hitLines.push(r.rendered.line);
        included.push(toIncluded(r.hit, r.category, r.rendered));
      }
      const afterMandatoryLen = buildComposedPrompt({ hitLines, toolHint }).length;
      if (afterMandatoryLen > softBudget) {
        softBudgetExceeded = true;
      }
    } else {
      // 超出模型硬上限：先预留暂停提示，再尽可能多地完整放入强制规则，绝不截断单条规则
      pauseRequired = true;
      softBudgetExceeded = true;
      const estimatedPauseLen = Math.min(220, Math.max(80, Math.floor(hardBudget * 0.25)));
      for (const r of renderedMandatory) {
        const nextLines = [...hitLines, r.rendered.line];
        if (canFitLines(nextLines, hardBudget, estimatedPauseLen)) {
          hitLines.push(r.rendered.line);
          included.push(toIncluded(r.hit, r.category, r.rendered));
        } else {
          const omittedRule = toOmitted(r.hit, r.category, "hard_limit");
          missingMandatoryRules.push(omittedRule);
          omitted.push(omittedRule);
        }
      }
      const usedWithoutPause = buildComposedPrompt({ hitLines, toolHint }).length;
      const availableForPause = hitLines.length > 0
        ? Math.max(0, hardBudget - usedWithoutPause - 2)
        : Math.max(0, hardBudget - (toolHint ? toolHint.length + 2 : 0));
      pauseBlock = buildPauseNotice(missingMandatoryRules, availableForPause);
    }
  }

  // 若强制规则已触发硬上限暂停，跳过所有可选记忆与地图；
  // 若仅超出软预算但未触发硬上限暂停，在硬预算余量内保底 560 字符容纳 1~2 条直接相关结论，避免语义召回被饿死。
  if (pauseRequired || softBudgetExceeded) {
    if (!pauseRequired && softBudgetExceeded && relevantItems.length > 0) {
      const afterMandatoryLen = buildComposedPrompt({ hitLines, toolHint }).length;
      const reserveBudget = Math.min(hardBudget, afterMandatoryLen + MIN_RELEVANT_GUARANTEE_CHARS);
      const guaranteeModes: MemoryPromptRepresentation[] = supportsTools
        ? ["short_abstract", "pointer"]
        : ["short_abstract"];
      let includedRelevantCount = 0;
      for (const item of relevantItems) {
        if (includedRelevantCount >= 2) {
          omitted.push(toOmitted(item.hit, item.category, "budget"));
          continue;
        }
        let placed = false;
        let sawDup = false;
        for (const mode of guaranteeModes) {
          const rendered = renderHitCandidate(
            item.hit,
            item.category,
            mode,
            fullAbstractMaxChars,
            shortAbstractMaxChars,
          );
          if (!rendered) continue;
          if (input.dedupeEvaluator) {
            const decision = input.dedupeEvaluator({
              hit: item.hit,
              category: item.category,
              rendered,
            });
            if (decision === "skip_duplicate") {
              sawDup = true;
              break;
            }
          }
          const candidateLines = [...hitLines, rendered.line];
          if (canFitLines(candidateLines, reserveBudget)) {
            hitLines.push(rendered.line);
            included.push(toIncluded(item.hit, item.category, rendered));
            includedRelevantCount += 1;
            placed = true;
            break;
          }
        }
        if (!placed) {
          omitted.push(toOmitted(item.hit, item.category, sawDup ? "duplicate" : "budget"));
        }
      }
      for (const item of [...pointerOnlyItems, ...memberItems]) {
        omitted.push(toOmitted(item.hit, item.category, "budget"));
      }
    } else {
      for (const item of [...relevantItems, ...pointerOnlyItems, ...memberItems]) {
        omitted.push(toOmitted(item.hit, item.category, pauseRequired ? "hard_limit" : "budget"));
      }
    }
    const promptText = buildComposedPrompt({ hitLines, pauseBlock, toolHint });
    return {
      promptText,
      included,
      omitted,
      repoMapIncluded: false,
      budgetUsed: promptText.length,
      budgetUnit: "chars",
      softBudget,
      hardBudget,
      softBudgetExceeded,
      missingMandatoryRules,
      pauseRequired,
      estimator: MEMORY_TOKEN_ESTIMATOR_ID,
      estimatedTokens: estimateMemoryTokens(promptText),
    };
  }

  // 辅助：在 softBudget 内尝试以多种表示形式装配单项（跳过超大项后继续评估后续更小项）
  const tryIncludeWithFallback = (
    hit: MemoryHit,
    category: MemoryPromptItemCategory,
    modes: MemoryPromptRepresentation[],
  ): "included" | "duplicate" | "budget" => {
    let sawDuplicate = false;
    for (const mode of modes) {
      const rendered = renderHitCandidate(
        hit,
        category,
        mode,
        fullAbstractMaxChars,
        shortAbstractMaxChars,
      );
      if (!rendered) continue;
      if (input.dedupeEvaluator) {
        const decision = input.dedupeEvaluator({ hit, category, rendered });
        if (decision === "skip_duplicate") {
          sawDuplicate = true;
          return "duplicate";
        }
      }
      const candidateLines = [...hitLines, rendered.line];
      if (canFitLines(candidateLines, softBudget)) {
        hitLines.push(rendered.line);
        included.push(toIncluded(hit, category, rendered));
        return "included";
      }
    }
    return sawDuplicate ? "duplicate" : "budget";
  };

  // Phase 2: 预留 1~2 条直接相关结论（在成员经验与可选地图之前分配）
  const reservedRelevant = relevantItems.slice(0, 2);
  const extraRelevant = relevantItems.slice(2);
  const modesForNonMandatory: MemoryPromptRepresentation[] = supportsTools
    ? ["full_abstract", "short_abstract", "pointer"]
    : ["full_abstract", "short_abstract"];

  const isPairDuplicate = (
    item: { hit: MemoryHit; category: MemoryPromptItemCategory },
    rendered: RenderedCandidate,
  ): boolean =>
    Boolean(input.dedupeEvaluator?.({ hit: item.hit, category: item.category, rendered }) === "skip_duplicate");

  if (reservedRelevant.length === 2) {
    const r0 = reservedRelevant[0]!;
    const r1 = reservedRelevant[1]!;
    const pairPlans: Array<[MemoryPromptRepresentation, MemoryPromptRepresentation]> = [
      ["full_abstract", "full_abstract"],
      ["full_abstract", "short_abstract"],
      ["short_abstract", "short_abstract"],
    ];
    let paired = false;
    for (const [m0, m1] of pairPlans) {
      const c0 = renderHitCandidate(r0.hit, r0.category, m0, fullAbstractMaxChars, shortAbstractMaxChars);
      const c1 = renderHitCandidate(r1.hit, r1.category, m1, fullAbstractMaxChars, shortAbstractMaxChars);
      if (!c0 || !c1) continue;
      if (isPairDuplicate(r0, c0) || isPairDuplicate(r1, c1)) {
        break;
      }
      const candidateLines = [...hitLines, c0.line, c1.line];
      if (canFitLines(candidateLines, softBudget)) {
        hitLines.push(c0.line, c1.line);
        included.push(toIncluded(r0.hit, r0.category, c0));
        included.push(toIncluded(r1.hit, r1.category, c1));
        paired = true;
        break;
      }
    }
    if (!paired) {
      for (const item of reservedRelevant) {
        const res = tryIncludeWithFallback(item.hit, item.category, modesForNonMandatory);
        if (res !== "included") {
          omitted.push(toOmitted(item.hit, item.category, res));
        }
      }
    }
  } else if (reservedRelevant.length === 1) {
    const item = reservedRelevant[0]!;
    const res = tryIncludeWithFallback(item.hit, item.category, modesForNonMandatory);
    if (res !== "included") {
      omitted.push(toOmitted(item.hit, item.category, res));
    }
  }

  // Phase 3: 不确定规则保守单行指针（不占正文预算）+ 成员经验 + 其余相关结论
  for (const item of pointerOnlyItems) {
    const res = tryIncludeWithFallback(item.hit, item.category, ["pointer"]);
    if (res !== "included") {
      omitted.push(toOmitted(item.hit, item.category, res));
    }
  }
  for (const item of [...memberItems, ...extraRelevant]) {
    const res = tryIncludeWithFallback(item.hit, item.category, modesForNonMandatory);
    if (res !== "included") {
      omitted.push(toOmitted(item.hit, item.category, res));
    }
  }

  // Phase 4: 可选 L0 Repo Map（不挤占规则与直接相关结论）
  let repoMapBlock: string | undefined;
  let repoMapIncluded = false;
  if (input.repoMapIndex && input.repoMapIndex.trim()) {
    const currentLen = buildComposedPrompt({ hitLines, toolHint }).length;
    const overheadWithoutMapBody = hitLines.length > 0
      ? currentLen + 2 + REPO_MAP_SECTION_HEADER.length + 1
      : REPO_MAP_SECTION_HEADER.length + 1 + (toolHint ? 2 + toolHint.length : 0);
    const remainingForMap = softBudget - overheadWithoutMapBody;
    const repoBudget = Math.min(MAX_REPO_MAP_CHARS, remainingForMap);
    const trimmedMap = input.repoMapIndex.trim();
    if (input.compactRepoMap && trimmedMap.length <= 240 && repoBudget >= trimmedMap.length) {
      repoMapBlock = `${REPO_MAP_SECTION_HEADER}\n${trimmedMap}`;
      repoMapIncluded = true;
    } else if (repoBudget >= MIN_REPO_MAP_BODY_CHARS) {
      const repoSlice = sliceLinesWithinBudget(trimmedMap, repoBudget);
      if (repoSlice.length >= MIN_REPO_MAP_BODY_CHARS || repoSlice.includes("\n")) {
        repoMapBlock = `${REPO_MAP_SECTION_HEADER}\n${repoSlice}`;
        repoMapIncluded = true;
      } else if (repoSlice.length > 0 && hitLines.length === 0) {
        repoMapBlock = `${REPO_MAP_SECTION_HEADER}\n${repoSlice}`;
        repoMapIncluded = true;
      }
    }
  }

  const promptText = buildComposedPrompt({ repoMapBlock, hitLines, toolHint });
  return {
    promptText,
    included,
    omitted,
    repoMapIncluded,
    budgetUsed: promptText.length,
    budgetUnit: "chars",
    softBudget,
    hardBudget,
    softBudgetExceeded,
    missingMandatoryRules,
    pauseRequired,
    estimator: MEMORY_TOKEN_ESTIMATOR_ID,
    estimatedTokens: estimateMemoryTokens(promptText),
  };
}

/**
 * L0/L1 硬预算上下文组装器（兼容字符串包装接口）。
 */
export function assembleMemoryPromptContext(input: AssembleMemoryPromptInput): string {
  return assembleMemoryPromptContextStructured(input).promptText;
}
