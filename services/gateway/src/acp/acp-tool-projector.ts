import type { ToolCallUpdate } from "@agentclientprotocol/sdk";
import { truncateUtf8Text } from "../agent-runtime-sanitize.js";
import { writePatch } from "../pi-agent-write-diff.js";
import { createAcpError, type AcpAgentProfile } from "./acp-profile.js";

export interface AcpToolDetail {
  key: string;
  title: string;
  body: string;
  truncated?: boolean;
  path?: string;
  format?: "diff";
  created?: boolean;
  insertions?: number;
  deletions?: number;
}

export interface AcpSubagentInfo {
  role?: string;
  typeName?: string;
  model?: string;
  prompt?: string;
  conversationId?: string;
}

export interface AcpToolState {
  title: string;
  kind: string;
  status: string;
  command?: string;
  exitCode?: number;
  subagent?: AcpSubagentInfo;
  fields: Map<string, AcpToolDetail>;
}

export const MAX_ACP_DIFF_LINES = 40_000;

// 维持原有换行数上限，避免 match 为超大输入分配整组结果。
function exceedsDiffLimit(before: string, after: string): boolean {
  let count = 0;
  for (const text of [before, after]) {
    for (let i = text.indexOf("\n"); i >= 0; i = text.indexOf("\n", i + 1)) {
      if (++count > MAX_ACP_DIFF_LINES) return true;
    }
  }
  return false;
}

const TOOL_KINDS: Record<string, string> = {
  execute: "shell",
  read: "read",
  edit: "edit",
  delete: "file-change",
  move: "file-change",
  search: "search",
  fetch: "fetch",
};

/** 只提取用于操作判断的已知字段；认证、环境及未知原始对象不进入历史。 */
export function updateAcpTool(
  profile: AcpAgentProfile,
  update: ToolCallUpdate,
  previous?: AcpToolState,
): AcpToolState {
  const status = update.status ?? previous?.status ?? "pending";
  // 已完成工具仍可补充详情，但迟到的进行中更新不能在轮次结束时被误判为失败。
  const next: AcpToolState = {
    ...previous,
    title: update.title?.trim() || previous?.title || "工具",
    kind: update.kind ?? previous?.kind ?? "other",
    status:
      previous && ["completed", "failed"].includes(previous.status) && !["completed", "failed"].includes(status)
        ? previous.status
        : status,
    fields:
      update.content != null || update.locations != null || update.rawInput != null || update.rawOutput != null
        ? new Map(previous?.fields)
        : previous?.fields ?? new Map(),
  };

  const add = (key: string, title: string, body: unknown, extra: Partial<AcpToolDetail> = {}) => {
    if (typeof body === "string") next.fields.set(key, { key, title, body, ...extra });
  };

  const raw = toRecord(update.rawInput);
  const result = toRecord(update.rawOutput);
  const command = toText(raw.command) ?? (next.kind === "execute" ? toText(update.rawInput) : undefined);
  if (command !== undefined) {
    next.command = command;
    add("command", "命令", command);
  }
  add("path", "文件", toText(raw.path) ?? toText(raw.Path) ?? toText(raw.file_path));
  add("query", "查询", toText(raw.query) ?? toText(raw.pattern));
  add("url", "地址", raw.url);
  add("cwd", "工作目录", raw.cwd);
  add("description", "说明", toText(raw.description) ?? toText(raw.summary));
  add("focus", "当前阶段", toText(raw.focus));
  if (update.locations != null) {
    add(
      "locations",
      "文件位置",
      update.locations
        .map((location) => `${location.path}${location.line == null ? "" : `:${location.line}`}`)
        .join("\n"),
    );
  }
  const exit = result.exitCode ?? result.exit_code;
  if (typeof exit === "number" && Number.isSafeInteger(exit)) next.exitCode = exit;

  // content 是整组替换，状态更新省略 content 时保留已知结果。
  if (update.content != null) {
    if (update.content.length > 128) throw createAcpError(profile, "limit");
    for (const key of next.fields.keys()) {
      if (key.startsWith("content:")) next.fields.delete(key);
    }
    const output: string[] = [];
    update.content.forEach((entry, index) => {
      if (entry.type === "content" && entry.content.type === "text") {
        output.push(entry.content.text);
      }
      if (entry.type === "diff") {
        // 仅跳过这一项的逐行预览，后续文件与会话事件仍需正常处理。
        if (exceedsDiffLimit(entry.oldText ?? "", entry.newText)) {
          add(
            `content:diff:${index}`,
            "Diff 详情",
            `文件过大（修改前后合计超过 ${MAX_ACP_DIFF_LINES} 行上限），已略过逐行 Diff 预览。`,
            {
              path: entry.path,
              format: "diff",
              created: entry.oldText == null,
              truncated: true,
              insertions: 0,
              deletions: 0,
            },
          );
          return;
        }
        const patch = writePatch(entry.oldText ?? "", entry.newText, entry.path, entry.oldText == null);
        let insertions = 0;
        let deletions = 0;
        // 用完整补丁统计，不能从 4 KB 预览推算文件增删行数。
        for (const line of patch.split("\n").slice(2)) {
          if (line.startsWith("+")) insertions++;
          else if (line.startsWith("-")) deletions++;
        }
        add(`content:diff:${index}`, "Diff 详情", patch, {
          path: entry.path,
          format: "diff",
          created: entry.oldText == null,
          insertions,
          deletions,
        });
      }
      if (entry.type === "content" && entry.content.type === "resource_link") {
        add(`content:resource:${index}`, "资源", entry.content.uri);
      }
    });
    add("content:output", "输出", output.join("\n"));
  }

  const rawText = toText(update.rawOutput) ?? toText(result.stdout) ?? toText(result.output) ?? toText(result.text);
  if (rawText !== undefined) add("raw-output", "结果", rawText);
  add("stderr", "错误输出", result.stderr);

  // 识别 ACP 子 Agent 调用（如 Antigravity invoke_subagent），提取角色、模型、任务提示与子会话 ID 供多端渲染子 Agent 卡片。
  const isSubagentCall =
    Boolean(previous?.subagent)
    || /\binvoke_subagent\b/i.test(next.title)
    || (typeof raw.Role === "string" && typeof raw.TypeName === "string");
  if (isSubagentCall) {
    const role = toText(raw.Role) ?? toText(raw.role) ?? previous?.subagent?.role;
    const typeName = toText(raw.TypeName) ?? toText(raw.typeName) ?? previous?.subagent?.typeName;
    const model = toText(raw.Model) ?? toText(raw.model) ?? previous?.subagent?.model;
    const prompt = toText(raw.Prompt) ?? toText(raw.prompt) ?? previous?.subagent?.prompt;
    const outputForId = next.fields.get("content:output")?.body ?? rawText ?? "";
    const convMatch = outputForId.match(/"conversationId"\s*:\s*"([^"]+)"/);
    const conversationId =
      toText(result.conversationId) ?? convMatch?.[1] ?? previous?.subagent?.conversationId;
    next.subagent = {
      ...(role ? { role } : {}),
      ...(typeName ? { typeName } : {}),
      ...(model ? { model } : {}),
      ...(prompt ? { prompt } : {}),
      ...(conversationId ? { conversationId } : {}),
    };
    if (role && /\binvoke_subagent\b/i.test(next.title)) {
      next.title = `子 Agent · ${role}`;
    }
    if (role) add("subagent:role", "子 Agent 角色", role);
    if (model) add("subagent:model", "子 Agent 模型", model);
    if (typeName) add("subagent:type", "子 Agent 类型", typeName);
    if (prompt) add("subagent:prompt", "任务指令", prompt);
    if (conversationId) add("subagent:conversationId", "子会话 ID", conversationId);
  }
  return next;
}

const previewCache = new WeakMap<
  Map<string, AcpToolDetail>,
  { details: AcpToolDetail[]; fullFields: Record<string, string> }
>();

function projectDetails(state: AcpToolState) {
  const cached = previewCache.get(state.fields);
  if (cached) return cached;
  const fullFields: Record<string, string> = {};
  const details: AcpToolDetail[] = [];
  for (const field of state.fields.values()) {
    if (!field.body) continue;
    const preview = truncateUtf8Text(field.body, 4000);
    details.push({ ...field, body: preview.text, ...(preview.truncated ? { truncated: true } : {}) });
    if (preview.truncated) fullFields[field.key] = field.body;
  }
  // 超量详情合并为可分页的文本，不静默丢弃后面的文件或输出。
  if (details.length > 256) {
    const rest = [...state.fields.values()]
      .filter((field) => field.body)
      .slice(255)
      .map((field) => `${field.title}\n${field.body}`)
      .join("\n\n");
    for (const detail of details.slice(255)) delete fullFields[detail.key];
    details.splice(255, details.length, {
      key: "more",
      title: "其他详情",
      body: truncateUtf8Text(rest, 4000).text,
      truncated: true,
    });
    fullFields.more = rest;
  }
  const projected = { details, fullFields };
  previewCache.set(state.fields, projected);
  return projected;
}

export function projectAcpTool(id: string, state: AcpToolState) {
  const { details, fullFields } = projectDetails(state);
  const subagent = state.subagent
    ? {
        ...(state.subagent.role ? { role: truncateUtf8Text(state.subagent.role, 256).text } : {}),
        ...(state.subagent.typeName ? { typeName: truncateUtf8Text(state.subagent.typeName, 128).text } : {}),
        ...(state.subagent.model ? { model: truncateUtf8Text(state.subagent.model, 128).text } : {}),
        ...(state.subagent.prompt ? { prompt: truncateUtf8Text(state.subagent.prompt, 2000).text } : {}),
        ...(state.subagent.conversationId
          ? { conversationId: truncateUtf8Text(state.subagent.conversationId, 128).text }
          : {}),
      }
    : undefined;
  return {
    item: {
      id,
      type: state.subagent
        ? "collabAgentToolCall"
        : state.kind === "execute"
          ? "commandExecution"
          : "dynamicToolCall",
      kind: state.kind,
      toolType: state.subagent ? "subagent" : TOOL_KINDS[state.kind] ?? "unknown",
      title: truncateUtf8Text(state.title, 1024).text,
      status: state.status === "in_progress" ? "inProgress" : state.status,
      ...(subagent ? { subagent } : {}),
      ...(state.command === undefined ? {} : { command: truncateUtf8Text(state.command, 4000).text }),
      ...(state.exitCode === undefined ? {} : { exitCode: state.exitCode }),
      ...(state.fields.has("content:output")
        ? { output: truncateUtf8Text(state.fields.get("content:output")!.body, 4000).text }
        : {}),
      details,
      ...(state.status === "completed"
        ? {
            changes: details
              .filter((detail) => detail.format === "diff" && detail.path)
              .map((detail) => ({
                path: detail.path,
                status: detail.created ? "added" : "modified",
                diff: detail.body,
                insertions: detail.insertions,
                deletions: detail.deletions,
                diffTruncated: detail.truncated === true,
                detailKey: detail.key,
              })),
          }
        : {}),
    },
    fullFields,
  };
}

function toRecord(value: unknown): Record<string, unknown> {
  return value !== null && typeof value === "object" && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : {};
}

function toText(value: unknown): string | undefined {
  return typeof value === "string" ? value : undefined;
}
