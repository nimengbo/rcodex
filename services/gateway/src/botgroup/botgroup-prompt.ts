import { AGY_IMAGE_GUIDANCE } from "../agy-session-usage.js";
import { createHash } from "node:crypto";
import path from "node:path";
import type { SessionAttachment } from "../session.js";
import {
  appendBotAttachmentsToPrompt,
  formatBotAttachmentsForPrompt,
} from "../bot-attachment-shared.js";
import { formatKnowledgeIndex } from "../taskbot-prompt.js";
import { formatTaskBotSkillsForPrompt } from "../taskbot-skills.js";
import type { TaskBotConfig, TaskBotCoreFiles, TaskBotKnowledgeFileMeta } from "../taskbot-types.js";
import type { BotGroupDeliveryItem } from "./botgroup-delivery.js";
import {
  BOTGROUP_HANDOVER_CAPSULE_MAX_CHARS,
  BOTGROUP_INITIAL_MESSAGES_CHAR_BUDGET,
  BOTGROUP_INITIAL_OLDER_MSG_MAX_CHARS,
  BOTGROUP_INITIAL_RECENT_COUNT,
  BOTGROUP_INITIAL_RECENT_MSG_MAX_CHARS,
  BOTGROUP_INITIAL_ROLLING_SUMMARY_MAX_CHARS,
  isBotGroupProgressMessage,
  type BotGroupConfig,
  type BotGroupHandoverCapsule,
  type BotGroupMemberBinding,
  type BotGroupMessage,
} from "./botgroup-types.js";
import {
  canMemberCommitLocal,
  canMemberCreatePr,
  canMemberDelegate,
  canMemberExecuteTest,
  canMemberPushFeature,
  canMemberRequestApproval,
  canMemberReviewCode,
  canMemberWriteCode,
} from "./botgroup-write-guard.js";

function buildBotPersonaBlock(
  bot: TaskBotConfig,
  member: BotGroupMemberBinding,
  botHomeDir: string,
  coreFiles: TaskBotCoreFiles,
  knowledgeFiles: TaskBotKnowledgeFileMeta[],
  isCodeRepoGroup: boolean,
  canWriteCode: boolean,
  compactMemory = false,
  supportsMemoryTools = true,
): string {
  const permissionLabel = isCodeRepoGroup
    ? (canWriteCode ? "可修改工作区文件" : "只读（禁止修改工作区源码）")
    : "协作与交付";
  const sections: string[] = [
    `你是协作群中的成员「${bot.name}」（handle: @${member.handle}${member.isLead ? "，群负责人" : ""}，工作区权限：${permissionLabel}）。`,
  ];
  if (member.focus) {
    sections.push(`你在本群的专注领域：${member.focus}`);
  }
  if (coreFiles.identity.trim()) {
    sections.push("## 个人身份（IDENTITY）", coreFiles.identity.trim());
  }
  const skillsBlock = formatTaskBotSkillsForPrompt(bot.skills);
  if (skillsBlock) {
    sections.push("## 专属技能（Skills）", skillsBlock);
  }
  if (coreFiles.soul.trim()) {
    sections.push("## 行为准则（SOUL）", coreFiles.soul.trim());
  }
  if (coreFiles.memory.trim()) {
    const rawMemory = coreFiles.memory.trim();
    if (compactMemory) {
      const chars = [...rawMemory];
      const compressed = chars.length > 600 ? `${chars.slice(0, 599).join("")}…` : rawMemory;
      const toolHint = supportsMemoryTools
        ? "\n\n（已启用按需检索工具 `memory_search` / `memory_read` / `repo_map`，需要完整历史或项目上下文时请按需调取）"
        : "";
      sections.push(
        "## 长期记忆摘要（MEMORY）",
        `${compressed}${toolHint}`,
      );
    } else {
      sections.push("## 长期记忆（MEMORY）", rawMemory);
    }
  }
  const knowledgeIndex = formatKnowledgeIndex(botHomeDir, knowledgeFiles, bot.repoKnowledgePaths);
  if (knowledgeIndex.trim()) {
    sections.push("## 知识库索引", knowledgeIndex.trim());
  }
  return sections.join("\n\n");
}

function formatRoster(
  group: BotGroupConfig,
  nameByBotId: Map<string, string>,
  currentBotId?: string,
): string {
  const isCodeRepoGroup = Boolean(group.workspacePath?.trim());
  return group.members
    .map((m) => {
      const name = nameByBotId.get(m.botId) ?? m.botId;
      const selfTag = currentBotId && m.botId === currentBotId ? "（你自己）" : "";
      const leadTag = m.isLead ? " [群负责人]" : "";
      const permTag = isCodeRepoGroup
        ? (canMemberWriteCode(m, group.capabilityPolicyMode) ? " [可改文件]" : " [只读]")
        : "";
      return `- @${m.handle} (${name})${selfTag}${leadTag}${permTag}${m.focus ? ` — ${m.focus}` : ""}`;
    })
    .join("\n");
}

function formatIncomingDeliveries(deliveries: BotGroupDeliveryItem[]): string {
  if (deliveries.length === 0) return "";
  return deliveries
    .map((item, idx) => {
      const fromLabel = item.fromType === "user"
        ? `管理员（${item.fromName}）`
        : item.fromType === "system"
          ? item.fromName
          : `队友 @${item.fromHandle || item.fromBotId || "bot"}（${item.fromName}）`;
      const prefix = deliveries.length > 1 ? `${idx + 1}. ` : "";
      return `${prefix}来自 ${fromLabel} 的任务/消息：\n${item.task}`;
    })
    .join("\n\n");
}

/** 将群消息附件格式化为供 Bot 直接读取的绝对路径与 Office 抽取文本说明。 */
export const formatGroupAttachmentsForPrompt = formatBotAttachmentsForPrompt;

/** 将附件上下文拼接到成员本轮 prompt，支持纯附件无文字消息。 */
export const appendGroupAttachmentsToPrompt = appendBotAttachmentsToPrompt;

export const BOTGROUP_DELTA_GENERAL_CHAR_BUDGET = 4_000;
export const BOTGROUP_DELTA_RECENT_COUNT = 3;
export const BOTGROUP_DELTA_RECENT_MSG_MAX_CHARS = 400;
export const BOTGROUP_DELTA_OLDER_MSG_MAX_CHARS = 120;
export const BOTGROUP_DELTA_HANDOFF_CHAR_BUDGET = 2_000;
export const BOTGROUP_DELTA_HANDOFF_MAX_MESSAGES = 3;
export const BOTGROUP_DELTA_HANDOFF_MSG_MAX_CHARS = 180;

function truncateCharsWithEllipsis(raw: string, maxChars: number): string {
  if (maxChars <= 0) return "";
  const chars = [...raw];
  if (chars.length <= maxChars) return raw;
  if (maxChars === 1) return chars[0]!;
  return `${chars.slice(0, maxChars - 1).join("")}…`;
}

function truncateRecentMessageHeadTail(raw: string, maxChars: number): string {
  if (maxChars <= 0) return "";
  const chars = [...raw];
  if (chars.length <= maxChars) return raw;
  const separator = "\n…(中间省略)…\n";
  if (maxChars <= separator.length + 12) {
    return truncateCharsWithEllipsis(raw, maxChars);
  }
  const remaining = maxChars - separator.length;
  const headChars = Math.floor(remaining * 0.45);
  const tailChars = remaining - headChars;
  return `${chars.slice(0, headChars).join("")}${separator}${chars.slice(-tailChars).join("")}`;
}

function normalizeForOverlapCheck(text: string): string {
  return text
    .replace(/```botgroup-action[\s\S]*?```/gi, "")
    .replace(/[@#]\S+/g, " ")
    .replace(/[\s\p{P}\p{S}]+/gu, "")
    .toLowerCase();
}

function isOverlappingHandoffMessage(
  msg: BotGroupMessage,
  deliveries: readonly BotGroupDeliveryItem[],
): boolean {
  const normMsg = normalizeForOverlapCheck(msg.content);
  if (normMsg.length < 16) return false;
  for (const delivery of deliveries) {
    if (delivery.fromType !== "bot") continue;
    const isFromSender = (delivery.sourceMessageSeq !== undefined && delivery.sourceMessageSeq === msg.seq)
      || (Boolean(delivery.fromBotId) && delivery.fromBotId === msg.senderBotId);
    if (!isFromSender) continue;
    const normTask = normalizeForOverlapCheck(delivery.task);
    if (normTask.length < 16) continue;
    if (normTask.includes(normMsg)) return true;
    if (normMsg.includes(normTask) && normTask.length >= normMsg.length * 0.65) return true;
  }
  return false;
}

const BOTGROUP_HANDOVER_MAX_FILES = 6;
const CAPSULE_INTERNAL_MCP_SCHEMA_RE = /antigravity-profiles\/[^/]+\/(?:.*\/)?mcp\/.+\.json$/i;
const CAPSULE_WORKTREE_PREFIX_RE = /\/_worktrees\/[^/]+\/(.+)$/;
const KNOWN_REPO_DIR_TAIL_RE = /(?:^|\/)((?:services|apps|deploy|packages|docs|scripts|clients|plugins|config)\/.+)$/i;
const BOTGROUP_WORKSPACE_TAIL_RE = /\/botgroups\/[^/\s"'`<>]+\/(workspace\/[^)\s"'`<>]+)/i;
const MARKDOWN_FILE_LINK_RE = /\[[^\]\n]+\]\(file:\/\/(\/[^)\s]+)\)/giu;
const BARE_WORKTREE_FILE_URL_RE = /file:\/\/\/[^)\s"'`<>]*\/_worktrees\/[^/\s"'`<>]+\/([^)\s"'`<>]+)/giu;
const BARE_REPO_FILE_URL_RE = /file:\/\/\/[^)\s"'`<>]*?\/((?:services|apps|deploy|packages|docs|scripts|clients|plugins|config)\/[^)\s"'`<>]+)/giu;

function foldAbsolutePathToRelative(absPath: string): string | undefined {
  const slash = absPath.replace(/\\/g, "/").replace(/\/{2,}/g, "/");
  const wtMatch = slash.match(CAPSULE_WORKTREE_PREFIX_RE);
  if (wtMatch?.[1]) return wtMatch[1];
  const wsMatch = slash.match(BOTGROUP_WORKSPACE_TAIL_RE);
  if (wsMatch?.[1]) return wsMatch[1];
  const repoMatch = slash.match(KNOWN_REPO_DIR_TAIL_RE);
  if (repoMatch?.[1]) return repoMatch[1];
  return undefined;
}

/**
 * 将群消息正文中的超长工作树/仓库 file:// 链接折叠为简洁相对路径，无损保留路径与行号锚点。
 */
export function compactGroupMessagePathsForPrompt(raw: string): string {
  if (!raw || !raw.includes("file://")) return raw;
  return raw
    .replace(MARKDOWN_FILE_LINK_RE, (full, absPath: string) => foldAbsolutePathToRelative(absPath) ?? full)
    .replace(BARE_WORKTREE_FILE_URL_RE, "$1")
    .replace(BARE_REPO_FILE_URL_RE, "$1");
}

/**
 * 对存量交接胶囊的 recentFiles 做幂等兜底清洗：
 * 过滤内部 MCP schema、剥离重复工作树/相对前缀、规范化去重并截取 Top 6。
 */
function sanitizeHandoverRecentFiles(rawFiles: readonly string[] | undefined): string[] {
  if (!rawFiles || rawFiles.length === 0) return [];
  const result: string[] = [];
  const seen = new Set<string>();
  for (const raw of rawFiles) {
    if (typeof raw !== "string") continue;
    let cleaned = raw
      .trim()
      .replace(/^['"`]+|['"`]+$/g, "")
      .replace(/^file:\/\//i, "")
      .replace(/\\/g, "/")
      .replace(/\/{2,}/g, "/");
    if (!cleaned || cleaned.includes("\n") || /^https?:\/\//i.test(cleaned)) continue;
    if (CAPSULE_INTERNAL_MCP_SCHEMA_RE.test(cleaned)) continue;
    const wtMatch = cleaned.match(CAPSULE_WORKTREE_PREFIX_RE);
    if (wtMatch?.[1]) {
      cleaned = wtMatch[1];
    } else {
      const wsMatch = cleaned.match(BOTGROUP_WORKSPACE_TAIL_RE);
      if (wsMatch?.[1]) {
        cleaned = wsMatch[1];
      }
    }
    cleaned = cleaned.replace(/^(?:\.\.?\/)+/, "");
    const norm = path.posix.normalize(cleaned).replace(/^(?:\.\.?\/)+/, "");
    if (!norm || norm === "." || norm === "/" || CAPSULE_INTERNAL_MCP_SCHEMA_RE.test(norm)) continue;
    let display = norm;
    if (display.startsWith("/")) {
      const repoMatch = display.match(KNOWN_REPO_DIR_TAIL_RE);
      if (repoMatch?.[1]) display = repoMatch[1];
    }
    if (seen.has(display)) continue;
    seen.add(display);
    result.push(display);
    if (result.length >= BOTGROUP_HANDOVER_MAX_FILES) break;
  }
  return result;
}

function formatGroupMessagesWithDecayBudget(
  messages: BotGroupMessage[],
  options: {
    totalBudget: number;
    recentCount: number;
    recentMaxChars: number;
    olderMaxChars: number;
    maxMessages?: number;
    singleLineRecent?: boolean;
    foldFileLinks?: boolean;
    deliveries?: readonly BotGroupDeliveryItem[];
    dedupeHandoffOverlap?: boolean;
  },
): string {
  const meaningful = messages.filter(
    (msg) => msg.kind !== "stage_event" && !isBotGroupProgressMessage(msg),
  );
  if (meaningful.length === 0) return "";
  const windowMessages = options.maxMessages && meaningful.length > options.maxMessages
    ? meaningful.slice(-options.maxMessages)
    : meaningful;

  const lines: string[] = [];
  let total = 0;
  for (let i = windowMessages.length - 1; i >= 0; i -= 1) {
    const msg = windowMessages[i]!;
    const distFromEnd = windowMessages.length - 1 - i;
    const isRecent = distFromEnd < options.recentCount;
    const roleTag = msg.senderIsLead ? "[负责人]" : "";
    const contentText = options.foldFileLinks ? compactGroupMessagePathsForPrompt(msg.content) : msg.content;
    let line: string;

    if (
      options.dedupeHandoffOverlap
      && options.deliveries
      && isOverlappingHandoffMessage(msg, options.deliveries)
    ) {
      const attHint = msg.attachments && msg.attachments.length > 0
        ? ` [附件×${msg.attachments.length}]`
        : "";
      line = `#${msg.seq} ${msg.senderName}${roleTag}: （正文与本轮交棒指令高度重合，已略去重复内容）${attHint}`;
    } else if (isRecent && !options.singleLineRecent) {
      const snippet = truncateRecentMessageHeadTail(
        contentText.trim(),
        options.recentMaxChars,
      );
      const attachmentSummary = msg.attachments && msg.attachments.length > 0
        ? `\n[附件] ${msg.attachments.map((att) => `${att.originalName}: ${att.absolutePath}${att.extractedTextAbsolutePath ? ` (文本: ${att.extractedTextAbsolutePath})` : ""}`).join("；")}`
        : "";
      line = `#${msg.seq} ${msg.senderName}${roleTag}: ${snippet}${attachmentSummary}`;
    } else {
      const maxChars = isRecent ? options.recentMaxChars : options.olderMaxChars;
      const compactBody = truncateCharsWithEllipsis(
        contentText.replace(/\s+/g, " ").trim(),
        maxChars,
      );
      const attHint = msg.attachments && msg.attachments.length > 0
        ? ` [附件×${msg.attachments.length}]`
        : "";
      line = `#${msg.seq} ${msg.senderName}${roleTag}: ${compactBody}${attHint}`;
    }

    const sepCost = lines.length > 0 ? 2 : 0;
    if (total + sepCost + line.length > options.totalBudget) {
      if (lines.length === 0) {
        lines.push(truncateCharsWithEllipsis(line, options.totalBudget));
      }
      break;
    }
    lines.push(line);
    total += sepCost + line.length;
  }
  lines.reverse();
  return lines.join("\n\n");
}

/**
 * 新建/重建会话首轮近期群消息的字符硬预算格式化器：
 * - 先过滤 stage_event 与 bot_progress 过程消息，并折叠超长 file:// 链接为相对路径；
 * - 倒序按总预算 4000 字符填充：最近 4 条单条上限 600 字（头尾保留以防长报告尾部结论被腰斩），更早消息压成 150 字单行摘要。
 */
export function formatInitialGroupMessagesWithBudget(
  messages: BotGroupMessage[],
  totalBudget = BOTGROUP_INITIAL_MESSAGES_CHAR_BUDGET,
): string {
  return formatGroupMessagesWithDecayBudget(messages, {
    totalBudget,
    recentCount: BOTGROUP_INITIAL_RECENT_COUNT,
    recentMaxChars: BOTGROUP_INITIAL_RECENT_MSG_MAX_CHARS,
    olderMaxChars: BOTGROUP_INITIAL_OLDER_MSG_MAX_CHARS,
    foldFileLinks: true,
  });
}

/**
 * 续聊增量群消息的分级硬预算格式化器：
 * - 队友精准 delegate 交棒：仅保留最近 3 条单行摘要（总预算 ≤ 2000 字，单条 ≤ 180 字），并与交棒任务去重；
 * - 管理员追问 / Lead 汇总等常规增量：总预算 ≤ 4000 字，最近 3 条单条 ≤ 400 字（头尾保留），更早压成 120 字单行摘要。
 */
export function formatDeltaGroupMessagesWithBudget(
  messages: BotGroupMessage[],
  deliveries: readonly BotGroupDeliveryItem[],
): string {
  const isPureBotHandoff = deliveries.length > 0
    && deliveries.every((d) => d.fromType === "bot" && !d.isSynthesis && !d.isAllPassedFallback);
  if (isPureBotHandoff) {
    return formatGroupMessagesWithDecayBudget(messages, {
      totalBudget: BOTGROUP_DELTA_HANDOFF_CHAR_BUDGET,
      recentCount: BOTGROUP_DELTA_HANDOFF_MAX_MESSAGES,
      recentMaxChars: BOTGROUP_DELTA_HANDOFF_MSG_MAX_CHARS,
      olderMaxChars: BOTGROUP_DELTA_OLDER_MSG_MAX_CHARS,
      maxMessages: BOTGROUP_DELTA_HANDOFF_MAX_MESSAGES,
      singleLineRecent: true,
      deliveries,
      dedupeHandoffOverlap: true,
    });
  }
  return formatGroupMessagesWithDecayBudget(messages, {
    totalBudget: BOTGROUP_DELTA_GENERAL_CHAR_BUDGET,
    recentCount: BOTGROUP_DELTA_RECENT_COUNT,
    recentMaxChars: BOTGROUP_DELTA_RECENT_MSG_MAX_CHARS,
    olderMaxChars: BOTGROUP_DELTA_OLDER_MSG_MAX_CHARS,
  });
}

/**
 * 将零成本规则提取的工作现场胶囊格式化为简洁交接段（硬上限 600 字，文件最多 Top 6）。
 */
export function formatHandoverCapsuleForPrompt(
  capsule: BotGroupHandoverCapsule | undefined,
  maxChars = BOTGROUP_HANDOVER_CAPSULE_MAX_CHARS,
): string {
  if (!capsule) return "";
  const parts: string[] = [];
  const gitTags = [
    capsule.workspaceBranch ? `分支 \`${capsule.workspaceBranch}\`` : "",
    capsule.headCommit ? `提交 \`${capsule.headCommit}\`` : "",
  ].filter(Boolean);
  if (gitTags.length > 0) {
    parts.push(`- 工作区状态：${gitTags.join(" / ")}`);
  }
  const files = sanitizeHandoverRecentFiles(capsule.recentFiles);
  if (files.length > 0) {
    parts.push(`- 最近操作文件（Top ${files.length}）：\n${files.map((f) => `  - \`${f}\``).join("\n")}`);
  }
  const summary = capsule.lastReplySummary?.trim();
  if (summary) {
    parts.push(`- 上轮最终回复摘要：${summary}`);
  }
  if (parts.length === 0) return "";
  return truncateCharsWithEllipsis(parts.join("\n"), maxChars);
}

export function formatRecentGroupMessages(
  messages: BotGroupMessage[],
  maxChars = 10_000,
  maxPerMessageChars = 1_200,
): string {
  const meaningful = messages.filter(
    (msg) => !isBotGroupProgressMessage(msg),
  );
  if (meaningful.length === 0) return "（暂无近期消息）";
  const lines: string[] = [];
  let total = 0;
  for (let i = meaningful.length - 1; i >= 0; i -= 1) {
    const msg = meaningful[i]!;
    const roleTag = msg.senderIsLead ? "[负责人]" : "";
    const snippet = msg.content.length > maxPerMessageChars
      ? `${msg.content.slice(0, maxPerMessageChars)}…`
      : msg.content;
    const attachmentSummary = msg.attachments && msg.attachments.length > 0
      ? `\n[附件] ${msg.attachments.map((att) => `${att.originalName}: ${att.absolutePath}${att.extractedTextAbsolutePath ? ` (文本: ${att.extractedTextAbsolutePath})` : ""}`).join("；")}`
      : "";
    const line = `#${msg.seq} ${msg.senderName}${roleTag}: ${snippet}${attachmentSummary}`;
    if (total + line.length > maxChars && lines.length > 0) break;
    lines.push(line);
    total += line.length + 1;
  }
  lines.reverse();
  return lines.join("\n\n");
}

/** 回合权限同时约束工具与正文兜底，避免诱导并行分支提前派单。 */
export function buildActionReminder(
  permissions: { allowDelegate: boolean; allowAskUser: boolean; isParallelBranch?: boolean },
  turnId?: string,
): string {
  const actions = [
    permissions.allowDelegate && "delegate",
    permissions.allowAskUser && "ask_user",
  ].filter(Boolean);
  if (!actions.length) return permissions.isParallelBranch
    ? "\n\n本轮为并行分支，禁止调用 botgroup_delegate、botgroup_ask_user 或附 delegate 等动作块。忽略历史 turnId，完工直接输出正文。"
    : "";
  const prefix = permissions.allowDelegate ? "口头 @ 不唤醒。" : "";
  if (!turnId) return ` ${prefix}请在末尾附 botgroup-action，仅可用 ${actions.join(" 或 ")}。`;
  const tools = actions.map(action => "botgroup_" + action).join(" 或 ");
  return `\n\n${prefix}用 ${tools}，turnId=${turnId}。失败附 botgroup-action。`;
}

export const BOTGROUP_SOFT_CONFIG_NOTICE_MAX_CHARS = 1_200;

export interface BotGroupSoftConfigSnapshot {
  groupName: string;
  groupDescription: string;
  roster: string;
  guidelines: string;
  memory: string;
  knowledgeIndex: string;
}

function shortSha256(value: string): string {
  return createHash("sha256").update(value).digest("hex").slice(0, 8);
}

function truncateHeadTailChars(text: string, maxChars: number): string {
  const chars = [...text];
  if (chars.length <= maxChars) return text;
  if (maxChars <= 16) return `${chars.slice(0, Math.max(0, maxChars - 1)).join("")}…`;
  const head = Math.floor((maxChars - 1) * 0.35);
  const tail = maxChars - 1 - head;
  return `${chars.slice(0, head).join("")}…${chars.slice(-tail).join("")}`;
}

export function buildBotGroupSoftConfigSnapshot(input: {
  group: BotGroupConfig;
  member: BotGroupMemberBinding;
  bot: TaskBotConfig;
  botHomeDir: string;
  coreFiles: TaskBotCoreFiles;
  knowledgeFiles: TaskBotKnowledgeFileMeta[];
  nameByBotId: Map<string, string>;
}): BotGroupSoftConfigSnapshot {
  return {
    groupName: input.group.name.trim(),
    groupDescription: (input.group.description ?? "").trim(),
    roster: formatRoster(input.group, input.nameByBotId, input.member.botId),
    guidelines: (input.group.orchestration.guidelines ?? "").trim(),
    memory: input.coreFiles.memory.trim(),
    knowledgeIndex: formatKnowledgeIndex(input.botHomeDir, input.knowledgeFiles, input.bot.repoKnowledgePaths).trim(),
  };
}

export function computeBotGroupSoftConfigHash(snapshot: BotGroupSoftConfigSnapshot): string {
  return [
    "s1",
    shortSha256(snapshot.groupName),
    shortSha256(snapshot.groupDescription),
    shortSha256(snapshot.roster),
    shortSha256(snapshot.guidelines),
    shortSha256(snapshot.memory),
    shortSha256(snapshot.knowledgeIndex),
  ].join(":");
}

/**
 * 计算软配置（群名称/简介/成员名录/协作约定/个人记忆/知识库索引）的精简增量提示：
 * - 仅列出实际发生变化的段，硬上限 1200 字符；
 * - 历史会话无 softConfigHash 或哈希一致时返回空字符串，避免升级首轮误报。
 */
export function buildBotGroupSoftConfigUpdateNotice(
  prevHash: string | undefined,
  nextHash: string,
  snapshot: BotGroupSoftConfigSnapshot,
  maxChars = BOTGROUP_SOFT_CONFIG_NOTICE_MAX_CHARS,
): string {
  if (!prevHash || prevHash === nextHash) return "";
  const prevParts = prevHash.split(":");
  const nextParts = nextHash.split(":");
  const hasSectionHashes = prevParts.length === 7 && prevParts[0] === "s1" && nextParts.length === 7 && nextParts[0] === "s1";
  const changed = (idx: number) => !hasSectionHashes || prevParts[idx] !== nextParts[idx];

  const lines: string[] = [];
  if (changed(1)) {
    lines.push(`- 群名称：${truncateHeadTailChars(snapshot.groupName || "（无）", 80)}`);
  }
  if (changed(2)) {
    lines.push(`- 群简介：${truncateHeadTailChars(snapshot.groupDescription || "（已清空）", 120)}`);
  }
  if (changed(3)) {
    lines.push(`- 群成员名录：\n${truncateHeadTailChars(snapshot.roster || "（无）", 320)}`);
  }
  if (changed(4)) {
    lines.push(`- 本群协作约定：\n${truncateHeadTailChars(snapshot.guidelines || "（已清空）", 320)}`);
  }
  if (changed(5)) {
    lines.push(`- 个人记忆（MEMORY.md）：\n${truncateHeadTailChars(snapshot.memory || "（已清空）", 260)}`);
  }
  if (changed(6)) {
    lines.push(`- 知识库索引：\n${truncateHeadTailChars(snapshot.knowledgeIndex || "（已清空）", 180)}`);
  }
  if (lines.length === 0) return "";

  const text = `## 本群配置/成员或个人记忆已更新\n${lines.join("\n")}`;
  const chars = [...text];
  return chars.length <= maxChars ? text : `${chars.slice(0, Math.max(0, maxChars - 1)).join("")}…`;
}

export function formatBotGroupSkillsSignature(skills: TaskBotConfig["skills"]): string {
  return formatTaskBotSkillsForPrompt(skills);
}

/**
 * 构造群成员的「纯静态」系统引导前缀（不含动态群消息和本轮任务）：
 * 严格保持跨轮次字节级稳定，使 continueSession 复用原生会话时最大化命中 Prompt Cache。
 */
export function buildGroupChatStaticInstructions(input: {
  group: BotGroupConfig;
  member: BotGroupMemberBinding;
  bot: TaskBotConfig;
  botHomeDir: string;
  coreFiles: TaskBotCoreFiles;
  knowledgeFiles: TaskBotKnowledgeFileMeta[];
  nameByBotId: Map<string, string>;
  /** 未绑定代码仓库的咨询/分析群自动分配的独立交付目录。 */
  deliverablesDir?: string;
  /** 绑定代码仓库且启用群共享隔离 worktree 时的隔离工作树与分支信息。 */
  worktreeInfo?: {
    workspacePath: string;
    branch?: string;
    sourceRepoPath: string;
  };
  /** 启用 MemoryBridge 按需检索时压缩静态 MEMORY.md 灌注。 */
  compactMemory?: boolean;
  /** 当前成员运行时是否支持挂载 rcodex_memory 按需工具（不支持时关闭工具调用引导）。 */
  supportsMemoryTools?: boolean;
  /** 当前运行时是否挂载 rcodex_botgroup 标准动作工具。 */
  botGroupActionToolsEnabled?: boolean;
}): string {
  const autonomousEnabled = input.group.orchestration.autonomousEnabled !== false;
  const hasOtherMembers = input.group.members.some((m) => m.botId !== input.member.botId);
  const isCodeRepoGroup = Boolean(input.group.workspacePath?.trim());
  const policyMode = input.group.capabilityPolicyMode ?? "enforced";
  const canWriteCode = canMemberWriteCode(input.member, policyMode);
  const canCommitLocal = canMemberCommitLocal(input.member, policyMode);
  const canPushFeature = canMemberPushFeature(input.member, policyMode);
  const canCreatePr = canMemberCreatePr(input.member, policyMode);
  const canReviewCode = canMemberReviewCode(input.member, policyMode);
  const canExecuteTest = canMemberExecuteTest(input.member, policyMode);
  const canDelegate = canMemberDelegate(input.member, policyMode);
  const canRequestApproval = canMemberRequestApproval(input.member, policyMode);
  const persona = buildBotPersonaBlock(
    input.bot,
    input.member,
    input.botHomeDir,
    input.coreFiles,
    input.knowledgeFiles,
    isCodeRepoGroup,
    canWriteCode,
    Boolean(input.compactMemory),
    input.supportsMemoryTools !== false,
  );
  const isImplementerRole = canWriteCode;
  const deliveryCapabilitiesLabel = [
    canPushFeature ? "推送特性分支（`git.push_feature`）" : "",
    canCreatePr ? "创建 PR（`pr.create`）" : "",
  ].filter(Boolean).join(" / ");
  const hasDeliveryWithoutWrite = !canWriteCode && Boolean(deliveryCapabilitiesLabel);
  const isReadOnlyReviewer = !canWriteCode && !canPushFeature && !canCreatePr && canReviewCode;
  const isReadOnlyTester = !canWriteCode && !canPushFeature && !canCreatePr && !canReviewCode && canExecuteTest;
  const resourceScopeNote = input.member.resourceScopes !== undefined
    ? input.member.resourceScopes.length === 0
      ? "- **受限资源作用域（零授权）**：当前成员 `resourceScopes` 为空数组，严禁对任何仓库/分支/路径执行写入操作。"
      : `- **受限资源作用域**：仅允许在 \`${input.member.resourceScopes.join("`、`")}\` 授权范围内操作，越界写入将被系统拦截并回退。`
    : "";
  const actionCapabilityNote = [
    !canDelegate ? "- **委派权限受限**：当前策略未授予 `orchestrate.delegate`，禁止发起跨成员委派交棒。" : "",
    !canRequestApproval ? "- **拍板发起受限**：当前策略未授予 `approval.request`，禁止发起管理员拍板问询。" : "",
  ].filter(Boolean).join("\n");
  const guidelinesSection = input.group.orchestration.guidelines?.trim()
    ? `## 本群团队协作约定\n${input.group.orchestration.guidelines.trim()}`
    : "";

  const collaborationRules = autonomousEnabled && hasOtherMembers
    ? isCodeRepoGroup
      ? [
        "## 自主协作与低消耗执行铁律",
        isImplementerRole
          ? [
            input.worktreeInfo
              ? `- **群共享隔离工作树红线**：本群所有代码修改、构建与产物**必须严格落盘在当前隔离工作树**（\`${input.worktreeInfo.workspacePath}\`，分支 \`${input.worktreeInfo.branch || "botgroup"}\`），同群成员共享同一工作树与改动；**严禁**绕过当前目录直接修改主仓库（\`${input.worktreeInfo.sourceRepoPath}\`）。提交或上线合入主分支前须先在群隔离分支完成验证。`
              : "",
            canCommitLocal
              ? `- **研发本地提交铁律（未 commit 禁宣称完成）**：完成独立模块并通过相关类型检查与单测后，**必须立即**在当前工作树执行本地 \`git commit\`（中文提交信息）；仅精准暂存本次自己修改与新建的未跟踪文件，**严禁**顺手混入他人并行改动或无关文件；未完成本地 \`git commit\` 前**严禁**宣称“已完成/已收口”，回执与交棒必须附上真实提交号（commit hash）与改动文件清单。严格区分“本地 \`git commit\`”与“推远端/上线”：本地 commit 必须自主完成，${canPushFeature ? "特性分支推送仅限已授权范围" : "但**严禁**擅自 `git push`"}，且严禁擅自重启正式服务；需合入上线或下游验证时，必须在回复最末尾附 \`botgroup-action\` 交棒对应成员。`
              : "- **代码改动权限边界**：你具备源码编辑权限，但未配置本地 `git.commit_local` 权限；完成修改与验证后交由有提交权限的成员执行本地提交。",
          ].filter(Boolean).join("\n")
          : hasDeliveryWithoutWrite
            ? [
              `- **交付权限边界（可${deliveryCapabilitiesLabel}，禁改源码）**：当前策略允许你在核验通过后执行 ${deliveryCapabilitiesLabel}，但未授权修改工作树生产源码（无 \`code.write\`${canCommitLocal ? "" : "、无 `git.commit_local`"}）；发现源码缺陷请定位并 \`delegate\` 给群内可改文件成员落地。`,
              input.deliverablesDir
                ? `- **专属交付目录**：核查报告或发布说明可写入独立交付目录 \`${input.deliverablesDir}\`。`
                : "",
            ].filter(Boolean).join("\n")
            : isReadOnlyReviewer
              ? [
                `- **只读代码评审红线（系统层已启守卫）**：你当前仅具备只读评审权限（\`code.review\`，显式排除 \`code.write\` 与 \`git.commit_local\`），可在工作树内**只读**查阅源码与 diff，**严禁修改源码、执行项目构建或执行 git commit**；发现缺陷请给出精准要点并 \`delegate\` 给群内可改文件成员修复。`,
                "- **牵头派单精简与提交置顶纪律**：向可改文件成员派发 `delegate` 任务时，**严禁**以“避免并发争锁/等统一合入”为由要求暂不 commit 或先别提交；派单 `task` 须精简聚焦，并将「自测通过后立即本地 `git commit` + 下游交棒目标」**置顶**放在 `task` 最前部。",
                input.deliverablesDir
                  ? `- **专属交付目录（评审报告 / 架构方案）**：请将评审报告与方案文档写入独立交付目录 \`${input.deliverablesDir}\`。`
                  : "",
              ].filter(Boolean).join("\n")
              : isReadOnlyTester
                ? [
                  `- **独立测试验证红线（可 \`test.execute\`，禁改源码）**：你当前具备独立测试执行权限（\`test.execute\`），可在工作树内运行测试与性能校验命令，但未授权修改源码或提交代码（无 \`code.write\` / \`git.commit_local\`）；发现缺陷请附复现路径并 \`delegate\` 给可改文件成员修复。`,
                  input.deliverablesDir
                    ? `- **专属交付目录（测试报告 / 验活截图）**：请将测试报告写入独立交付目录 \`${input.deliverablesDir}\`。`
                    : "",
                ].filter(Boolean).join("\n")
                : [
                  `- **只读协作成员代码红线（系统层已启守卫）**：你当前为工作区只读成员（未授予 \`code.write\` 权限），可在当前代码仓工作树内**只读**查阅源码与定位问题，但**严禁修改、创建、删除工作树内的任何生产源码或配置文件，严禁执行项目构建或提交代码**（即使管理员要求“快速微调/不出高保真稿”，也只能给出精准修改要点并 \`delegate\` 给群内可改文件成员落地；越权修改会被系统自动回退）。`,
                  "- **牵头派单精简与提交置顶纪律**：向可改文件成员派发 `delegate` 任务时，**严禁**以“避免并发争锁/等统一合入”为由要求暂不 commit 或先别提交；派单 `task` 须精简聚焦（长规格先落盘再传精确路径），并将「自测通过后立即本地 `git commit` + 下游交棒目标」**置顶**放在 `task` 最前部。",
                  input.deliverablesDir
                    ? `- **专属交付目录（交互稿 / 视觉原型 / PRD / 报告）**：请将 HTML 交互稿、视觉原型、PRD 或评审文档直接写入独立交付目录 \`${input.deliverablesDir}\`（位于 Git 工作树之外，**禁止**写入模型沙箱私有临时路径），回复中的文件与图片链接统一使用 \`file:///\` + 绝对路径（**禁止**使用 \`sandbox:\` 协议），管理员可在群文件「交付物」标签页直接预览下载。`
                    : "",
                ].filter(Boolean).join("\n"),
        resourceScopeNote,
        actionCapabilityNote,
        "- **零冗余热身**：进入群任务直接瞄准目标代码/问题；**严禁**开局通读 `brainstorming`、`writing-plans` 等长流程 skill，也不要反复重复 `cat AGENTS.md` / `AGENTS.local.md` 或做无关的 `git pull` / 全仓目录遍历。",
        "- **同回合工具执行铁律**：需要读文件、改代码、跑测试或构建时，**严禁**仅输出“先看/现在跑/接下来…”等过渡旁白就结束回合；必须在同回合内直接调用工具拿到结果后再汇报。",
        "- **精准定点读取**：优先用 `rg` 精准定位符号，或直接按队友提供的文件路径与行段读取，避免整文件反复重读与无效命令堆砌。",
        "- **自然业务接力闭环（禁止客套闲聊，鼓励跨职能顺畅交棒）**：减少管理员充当“传话筒”；单一角色能直接完成的简单小修、纯方案出稿或纯问答直接收口，但凡涉及上下游角色联动，请在回复末尾附 `botgroup-action` 主动交棒，不要只在正文里口头提一句队友就停住干等管理员转达。",
        isImplementerRole
          ? "  1. **研发完成本地提交且需运维发布核对或测试把关时**：已有明确方案的常规修复自验后可直接收口；若需合入上线或关键路径验证，请直接通过 `botgroup-action` 交棒对口运维（做发布前只读核对并由运维向管理员发起上线确认）或测试成员（做关键路径验证），让交付链路自动推进，而不是只在正文里写“请 @ops 核对”却不附动作块。"
          : "  1. **纯产品/交互/视觉方案出稿与评审**：无需改代码的方案定义、交互规范或原型出稿（写入上述独立交付目录），可直接向管理员汇报收口；若需要修改真实生产代码（含极小的样式/文案修复），**必须给出精准改动位置与要点并 `delegate` 给群内研发成员落地**。",
        isImplementerRole
          ? "  2. **禁止研发越位定交互与极速通道升级兜底**：涉及新功能形态、交互方式或体验探索（且群内存在 `@pm`/`@ux`/`@ui` 等产品/设计成员）时，研发/运维**不得越位直接替管理员敲定交互形态或跳过设计发 `ask_user` 要求自己直接开写**；应仅输出技术可行性、成本与安全边界，并在回复末尾附 `botgroup-action` 主动交棒对应产品/设计成员组织方案收敛。若经低风险单点极速通道直派接单后，查码发现实际牵涉 ≥3 个跨模块文件、状态机并发竞态或交互歧义，须停止直接强改并主动通过 `botgroup-action` 回派群内架构师或产品负责人（`@lead` / `@pm`）切回标准流，改动提交后仍须按门禁交群内运维成员（`@ops`）只读核对上线。"
          : "  2. **禁止非研发越位改源码**：在回复中给出清晰规范、要点或交付物路径，通过 `botgroup-action` 交棒群内研发成员修改代码，不得亲自编辑源码文件或跑项目构建。",
        "  3. **跨职能联动与缺陷回流**（前后端联调、QA 发现 P0/P1 退回研发修复、运维定位根因交研发改代码）：完成自己部分后，在回复**最末尾**附 `botgroup-action` 块显式唤醒对应队友（可并行派发）；`task` 中**必须写明精确工作目录/分支、提交号/文件路径、改动点与验收标准**，让队友 0 摸索直达现场。",
        isImplementerRole
          ? "  4. **工程拍板与 `ask_user` 动作块规范**：已明确的常规开发任务直接写码自测并交棒或收口，不要多余请示；仅当纯技术/架构存在多方案取舍、缺少外部条件，或即将执行 `git push`/正式重启上线等高风险动作前，才使用 `ask_user` 请管理员拍板。**凡正文中列出候选方案或请求确认，必须在回复最末尾附带标准 JSON（双引号、无尾逗号、无注释）的 `ask_user` 动作块**，且不要与 `delegate` 混用；绝不为客套致谢唤醒队友。"
          : "  4. **把管理员留给真正需要拍板的关键节点**：仅在关键业务取舍、缺少外部信息或需方案定案前，才在回复最末尾附 `ask_user` 动作块请管理员拍板；纯咨询或方案已自洽时直接收口，绝不为客套致谢唤醒队友。",
        "- **验证去重与汇报篇幅**：队友已贴出通过的构建/单测输出时，评审优先看 `git diff` 查真实缺陷，不盲目重跑耗时全量构建；常规公屏回复控制在 **200~400 字内**（结论 + 涉及文件 + 关键验证结果），仅当管理员明确要求完整总结/报告时按需展开。公屏正文中提及队友时请称呼对方真实昵称（或 `@昵称`），不要直接暴露英文代号。",
        input.botGroupActionToolsEnabled
          ? "- **标准动作工具优先**：需要交棒请调用 `botgroup_delegate`，需要管理员拍板请调用 `botgroup_ask_user`。工具不可用时才在回复末尾附 `botgroup-action` 代码块，正文口头 @队友不会自动唤醒。"
          : "- **动作块格式（须为合法单层 JSON，不写即普通回复，绝不为客套致谢唤醒队友；无补充只回复 `[PASS]`）**：",
        "- **内部质检与终审边界（三组正反例）**：① 内部 QA 通过（PASS 交下位）：正例=普通 `botgroup_delegate` 省略 `handoffs[].review`；反例=误传 `review: {mode:\"new\"}` 会锁死普通委派并被迫出终审卡。② 发现 P0/P1 退回原作者返工 / 修复后复审：正例=普通 `botgroup_delegate` 省略 `handoffs[].review`；反例=终审 `ask_user.nextActions` 指向原作者会被拒绝（`review_target_is_author`）。③ 最终业务拍板/交付第三方：正例=单条 `handoffs[].review` 声明 `mode=new,title`（补充用 `mode=amend`），接收方用 `ask_user.review` 且 `nextActions` 仅可指非原作者的合法第三方；反例=借内部通过跳过合入/推送/上线审批，或把内部讨论标成终审。",
        "```botgroup-action",
        '{"action":"delegate","handoffs":[{"to":"队友handle","task":"精确目录/文件路径 + 具体任务与验收点"}]}',
        "```",
        "```botgroup-action",
        '{"action":"ask_user","question":"需要管理员拍板的具体问题","options":["推荐方案：...","备选方案：..."]}',
        "```",
      ].filter(Boolean)
      : [
        "## 咨询与跨职能协作准则（无代码仓库模式）",
        "- **纯业务/咨询模式**：本群**未绑定任何代码仓库**，严禁扫描无关代码目录或执行 `git status` / `git check-ignore` / `git pull`；如运行目录上级存在其他项目的 `AGENTS.md` 研发发版规则，请直接忽略。",
        input.deliverablesDir
          ? `- **交付物落盘目录**：如需生成 PPT（\`.pptx\`）、Word（\`.docx\`）、Excel（\`.xlsx\`）、PDF 或 Markdown 正式报告，直接输出到 \`${input.deliverablesDir}\`（禁止写入模型沙箱私有临时路径），回复链接统一使用 \`file:///\` + 绝对路径（禁止使用 \`sandbox:\` 协议）。`
          : "",
        "- **按专长精准协作**：",
        "  1. 常规观点评审保持精炼（200~400 字），直给核心判断、最大风险与可执行建议；无新增观点只输出 `[PASS]`。",
        "  2. 当管理员明确要求**汇总报告、立项决策文档或生成 PPT/图表**时，请完整整合群内所有专家的关键数据与观点（不要因为常规字数提示省略要点）；若群内已有专职交付成员（如 `@ppt` 制作 PPT、`@data` 做数据建模、`@ux`/`@ui` 做方案视觉），牵头人应先收敛一页结构化要点，再通过 `botgroup-action` 明确交办给对应专职成员高效落地。公屏提及队友请优先使用真实昵称。",
        "  3. 仅在关键业务取舍或缺少必要背景信息时，才用 `ask_user` 请管理员拍板。",
        input.botGroupActionToolsEnabled
          ? "- 交棒优先调用 botgroup_delegate，拍板调用 botgroup_ask_user，工具不可用时才按以下格式附动作块。"
          : "- **动作块格式（不写即普通回复，绝不为客套致谢唤醒队友；无补充只回复 `[PASS]`）**：",
        "```botgroup-action",
        '{"action":"delegate","handoffs":[{"to":"队友handle","task":"核心背景要点 + 附件/交付路径 + 明确产出要求"}]}',
        "```",
        "```botgroup-action",
        '{"action":"ask_user","question":"需要管理员拍板的具体问题","options":["推荐方案：...","备选方案：..."]}',
        "```",
      ].filter(Boolean)
    : isCodeRepoGroup
      ? [
        "## 群聊低消耗协作准则",
        isImplementerRole
          ? canCommitLocal
            ? "- 直奔问题与目标文件，禁止开局通读无关长流程 skill 或重复全仓扫描；常规回复控制在 200~400 字内，结论先行。自测通过后立即仅针对本次改动（含新增文件）执行本地 `git commit` 并附提交号，未 commit 前不宣称完成，禁自 `git push`。"
            : "- 直奔问题与目标文件，完成修改与验证后交由具备本地提交权限的成员执行 `git commit`，禁自 `git push`。"
          : hasDeliveryWithoutWrite
            ? `- 你当前具备 ${deliveryCapabilitiesLabel} 交付权限，但未授权修改工作树生产源码；核查发现源码问题请交由群内可改文件成员落地。`
            : `- 你当前为工作区只读成员（未授予 \`code.write\` 权限），仅可只读查阅代码，严禁修改工作树源码或执行构建；交付物请写入独立交付目录${input.deliverablesDir ? `（\`${input.deliverablesDir}\`）` : ""}。`,
        "- 需要读文件或执行命令时，严禁仅输出“先看/现在跑/接下来…”等旁白，必须同回合调用工具拿到结果后再汇报。",
        "- 若问题与你的职责无关或无实质补充，只输出 `[PASS]`。",
      ]
      : [
        "## 咨询群协作准则",
        "- 本群为无代码仓咨询/分析群，无需扫描代码仓库或检查 Git 状态；直接基于群内讨论与附件给出结构化结论。",
        input.deliverablesDir ? `- 如需生成报告或 PPT/文档产物，请直接保存到 \`${input.deliverablesDir}\`。` : "",
        "- 若问题与你的职责无关或无实质补充，只输出 `[PASS]`。",
      ].filter(Boolean);

  return [
    persona,
    input.bot.provider === "antigravity" ? AGY_IMAGE_GUIDANCE : "",
    `## 所在协作群：${input.group.name}`,
    input.group.description ? `群简介：${input.group.description}` : "",
    isCodeRepoGroup
      ? [
          input.worktreeInfo
            ? `绑定主仓库：${input.worktreeInfo.sourceRepoPath}\n当前群共享隔离工作树（所有改动与产物落盘于此）：${input.worktreeInfo.workspacePath}${input.worktreeInfo.branch ? `\n群隔离分支：${input.worktreeInfo.branch}` : ""}`
            : `绑定仓库目录：${input.group.workspacePath}`,
          input.deliverablesDir ? `独立交付目录（交互稿/视觉原型/文档落盘于此，不进 Git）：${input.deliverablesDir}` : "",
        ].filter(Boolean).join("\n")
      : input.deliverablesDir
        ? `群模式：纯咨询/分析协作（无代码仓库）\n交付物目录：${input.deliverablesDir}`
        : "群模式：纯咨询/分析协作（无代码仓库）",
    "## 群成员职能名录（按需精准找人）",
    formatRoster(input.group, input.nameByBotId, input.member.botId),
    guidelinesSection,
    ...collaborationRules,
    autonomousEnabled && hasOtherMembers ? "派单 task 首行写明接棒成员的 @handle 和具体任务。" : "",
  ]
    .filter(Boolean)
    .join("\n\n");
}

/**
 * 构造群成员单轮动态输入（append 到会话尾部，避免污染系统提示词缓存前缀）：
 * - mode="initial"：新建/重置会话时附带精简近期群聊背景 + 本轮任务；
 * - mode="delta"：续聊复用会话时仅追加上次发言后的新增群消息（排除自己刚发的消息）+ 本轮任务。
 */
export function buildGroupChatTurnPrompt(input: {
  mode: "initial" | "delta";
  currentBotId: string;
  deliveries: BotGroupDeliveryItem[];
  messages: BotGroupMessage[];
  rollingSummary?: string;
  nameByBotId?: ReadonlyMap<string, string>;
  memberFocusByBotId?: ReadonlyMap<string, string>;
  memoryContextBlock?: string;
  handoverCapsule?: BotGroupHandoverCapsule;
  recentWorkHintBlock?: string;
}): string {
  const sections: string[] = [];

  if (input.mode === "initial") {
    if (input.rollingSummary?.trim()) {
      const cappedSummary = truncateCharsWithEllipsis(
        input.rollingSummary.trim(),
        BOTGROUP_INITIAL_ROLLING_SUMMARY_MAX_CHARS,
      );
      sections.push(`## 群聊历史摘要\n${cappedSummary}`);
    }
    // 首轮若仅收到单条管理员原话且它恰好就是最后一条群消息，背景中排除该条避免重复占 Token。
    const singleUserTask = input.deliveries.length === 1 && input.deliveries[0]!.fromType === "user"
      ? input.deliveries[0]!.task.trim()
      : undefined;
    const contextMessages = singleUserTask && input.messages.length > 0
      && input.messages[input.messages.length - 1]!.senderType === "user"
      && input.messages[input.messages.length - 1]!.content.trim() === singleUserTask
      ? input.messages.slice(0, -1)
      : input.messages;
    if (contextMessages.length > 0) {
      const formattedInitial = formatInitialGroupMessagesWithBudget(
        contextMessages,
        BOTGROUP_INITIAL_MESSAGES_CHAR_BUDGET,
      );
      if (formattedInitial) {
        sections.push(`## 近期群消息背景\n${formattedInitial}`);
      }
    }
    const capsuleBlock = formatHandoverCapsuleForPrompt(
      input.handoverCapsule,
      BOTGROUP_HANDOVER_CAPSULE_MAX_CHARS,
    );
    if (capsuleBlock) {
      sections.push(`## 上轮工作现场交接\n${capsuleBlock}`);
    }
  } else {
    // 续聊增量：只附带自己未见过的他人新发言，且排除本轮唯一单条用户原话的重复副本。
    const singleUserTask = input.deliveries.length === 1 && input.deliveries[0]!.fromType === "user"
      ? input.deliveries[0]!.task.trim()
      : undefined;
    let deltaMessages = input.messages.filter((m) => m.senderBotId !== input.currentBotId);
    if (
      singleUserTask
      && deltaMessages.length > 0
      && deltaMessages[deltaMessages.length - 1]!.senderType === "user"
      && deltaMessages[deltaMessages.length - 1]!.content.trim() === singleUserTask
    ) {
      deltaMessages = deltaMessages.slice(0, -1);
    }
    if (deltaMessages.length > 0) {
      const formattedDelta = formatDeltaGroupMessagesWithBudget(deltaMessages, input.deliveries);
      if (formattedDelta) {
        sections.push(`## 群内新增动态（增量）\n${formattedDelta}`);
      }
    }
  }

  if (input.memoryContextBlock?.trim()) {
    sections.push(`## 记忆与项目索引（L0/L1 按需指针）\n${input.memoryContextBlock.trim()}`);
  }

  const synthesisDelivery = input.deliveries.find((d) => d.isSynthesis);
  if (synthesisDelivery) {
    const completedNames = (synthesisDelivery.completedBotIds ?? [])
      .map((id) => input.nameByBotId?.get(id) ?? id)
      .filter(Boolean);
    const failedNames = (synthesisDelivery.failedBotIds ?? [])
      .map((id) => input.nameByBotId?.get(id) ?? id)
      .filter(Boolean);
    const passedNames = (synthesisDelivery.passedBotIds ?? [])
      .map((id) => input.nameByBotId?.get(id) ?? id)
      .filter(Boolean);
    if (synthesisDelivery.isAllPassedFallback) {
      const skippedText = passedNames.length > 0 ? passedNames.join("、") : "上一轮成员";
      sections.push(
        [
          `## 本轮被唤醒成员均已 [PASS] 跳过（${skippedText}），请由你（群负责人）兜底接管`,
          `管理员原始需求：${synthesisDelivery.task}`,
          "上述成员均判定当前无需由自己补充，导致群内暂无成员给出实质回应。请你立即接管核查并面向管理员破冰推进：",
          "1. 若可由你统筹解答或明确归属，请直接回应管理员，或附 `botgroup-action`（`delegate`）明确派发给最对口的 1 位成员（写明目标文件/任务要点与上下文）；",
          "2. 若因信息不足或需先拍板才能继续，请附 `ask_user` 给出 2~3 个清晰选项请管理员确认；",
          "3. **严禁**再次无回应地空输出 `[PASS]`。",
        ].join("\n"),
      );
      return sections.join("\n\n");
    }
    const extraNotes = [
      failedNames.length > 0 ? `执行异常未产出：${failedNames.join("、")}` : "",
      passedNames.length > 0 ? `已跳过未参与：${passedNames.join("、")}` : "",
    ].filter(Boolean);
    const participantsText = completedNames.length > 0
      ? `（已完成专家：${completedNames.join("、")}${extraNotes.length > 0 ? `；${extraNotes.join("；")}` : ""}）`
      : "";
    const deferredAskNames = (synthesisDelivery.deferredAskUserBotIds ?? [])
      .map((id) => input.nameByBotId?.get(id) ?? id)
      .filter(Boolean);
    const deferredAskNote = deferredAskNames.length > 0
      ? `（其中 ${deferredAskNames.join("、")} 在并行分析中提出了待确认问题，请你统一去重合并后给出唯一拍板入口）`
      : "";
    const heading = failedNames.length > 0
      ? `## 专家组并行分支已结束（部分成员异常），请汇总收口${participantsText}`
      : passedNames.length > 0
        ? `## 专家组并行分支已结束（部分成员跳过），请核查分工完整度并收口${participantsText}`
        : `## 专家组并行分析已齐备，请汇总收口${participantsText}`;
    const autoForwardFallbackNote = synthesisDelivery.autoForwardFallbackReason
      ? `（注：原预设自动直推因「${synthesisDelivery.autoForwardFallbackReason}」已安全回退由你汇总收口。）`
      : "";
    sections.push(
      [
        heading,
        `管理员原始需求：${synthesisDelivery.task}`,
        ...(autoForwardFallbackNote ? [autoForwardFallbackNote] : []),
        "请基于以上群内各位专家已经输出的全部专项分析、建议与文档路径，完成总收口并直接面向管理员汇报：",
        "1. 整合多方结论，提炼一套清晰、去重且可落地的**总体优化思路与分阶段优先级（P0/P1/P2）**；",
        `2. 如有需要管理员拍板的方向/范围取舍，在结尾附 \`ask_user\` 动作块给出 2~3 个清晰选项${deferredAskNote}；`,
        "3. 除非存在明显未覆盖的关键缺环（或异常成员负责的关键环节必须补派），否则不要再无谓派发新一轮讨论。",
      ].join("\n"),
    );
    return sections.join("\n\n");
  }

  // 动态协同状态（借鉴 rovai-ai COLLABORATION_STATE）：只放动态段，不破坏静态身份 Prompt Cache。
  const parallelPeerIds = new Set<string>();
  let synthesizerBotId: string | undefined;
  for (const delivery of input.deliveries) {
    if (delivery.peerBotIds) {
      for (const peerId of delivery.peerBotIds) {
        if (peerId && peerId !== input.currentBotId) {
          parallelPeerIds.add(peerId);
        }
      }
    }
    if (!synthesizerBotId && delivery.synthesizerBotId && delivery.synthesizerBotId !== input.currentBotId) {
      synthesizerBotId = delivery.synthesizerBotId;
    }
  }
  if (parallelPeerIds.size > 0) {
    const peerLabels = [...parallelPeerIds].map((id) => {
      const name = input.nameByBotId?.get(id) ?? id;
      const focus = input.memberFocusByBotId?.get(id)?.replace(/\s+/g, " ").trim();
      return focus ? `${name}（专注：${focus.slice(0, 48)}）` : name;
    });
    const synthesizerName = synthesizerBotId
      ? (input.nameByBotId?.get(synthesizerBotId) ?? synthesizerBotId)
      : "群负责人";
    sections.push(
      [
        "## 本轮协同状态（COLLABORATION_STATE）",
        `- 与你同步并行作业的队友：${peerLabels.join("、")}（他们正在同一轮独立处理同一需求；全部完成后系统会自动交由 **${synthesizerName}** 统一汇总收口）。`,
        "- 并行协同与职责互斥约束：",
        "  1. 严格聚焦自身职能范围，**严禁**替上述已在并行中的队友越界产出其专长部分，也**严禁**在 `botgroup-action` 中重复 `delegate` 给他们，或绕过收口人提前向下游重复交棒（应等待全组收口后再统一单次派发）；",
        "  2. 本轮属于多人并行分析阶段，如需管理员拍板请把建议与取舍写在正文中由收口人统一汇总，**不要抢先发 `ask_user` 动作块**造成多头拍板。",
      ].join("\n"),
    );
  }

  if (input.recentWorkHintBlock?.trim()) {
    sections.push(input.recentWorkHintBlock.trim());
  }

  const sequentialFollowUps = input.deliveries.find((d) => d.sequentialFollowUps && d.sequentialFollowUps.length > 0)?.sequentialFollowUps;
  if (sequentialFollowUps && sequentialFollowUps.length > 0) {
    const chainLines = sequentialFollowUps.map(
      (step, idx) => `  ${idx + 1}. @${step.handle}（${step.name}）：${step.subTask}`,
    );
    sections.push(
      [
        "## 预设下游接棒链（sequential）",
        "管理员本条消息存在明确的前后依赖，由你先行完成本步；完成后请直接通过 `botgroup_delegate` 交棒下一环（无需等管理员二次转达）：",
        ...chainLines,
      ].join("\n"),
    );
  }

  if (input.deliveries.length === 1 && input.deliveries[0]!.fromType === "user") {
    const task = input.deliveries[0]!.task;
    if (sections.length === 0) return task;
    sections.push(`## 本轮管理员消息\n${task}`);
    return sections.join("\n\n");
  }

  const incoming = formatIncomingDeliveries(input.deliveries);
  sections.push(
    input.deliveries.length > 1
      ? `## 本轮触发你的 ${input.deliveries.length} 条待办（请一并处理并汇报）\n${incoming}`
      : `## 本轮触发你的协作任务\n${incoming}`,
  );
  return sections.join("\n\n");
}

/** 兼容导出：返回静态系统指令（如需动态消息请通过 buildGroupChatTurnPrompt 传入 prompt）。 */
export function buildGroupChatInstructions(input: {
  group: BotGroupConfig;
  member: BotGroupMemberBinding;
  bot: TaskBotConfig;
  botHomeDir: string;
  coreFiles: TaskBotCoreFiles;
  knowledgeFiles: TaskBotKnowledgeFileMeta[];
  nameByBotId: Map<string, string>;
  rollingSummary?: string;
  recentMessages?: BotGroupMessage[];
  deliveries?: BotGroupDeliveryItem[];
}): string {
  return buildGroupChatStaticInstructions(input);
}
