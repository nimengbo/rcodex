import type { CallbackReceipt } from "./botgroup/botgroup-task-callback.js";
type ProtectedCallback = { key:string; epoch:string; receipt?:CallbackReceipt };
type StoredThread = TaskBotChatThreadDetail & { callbackProtection?: ProtectedCallback[] };

import { isDeepStrictEqual } from "node:util";
import { randomBytes, randomUUID } from "node:crypto";
import fs from "node:fs/promises";
import path from "node:path";
import type { SessionAttachment, SessionProvider, SessionReasoningEffort } from "./session.js";
import { ensurePathInside } from "./attachment.js";
import { readTaskBotAttachmentMeta } from "./taskbot-attachment.js";
import { parseTaskBotSkills } from "./taskbot-skills.js";
import {
  assertValidBotId,
  isTerminalTaskStatus,
  assertValidTaskId,
  assertValidThreadId,
  computeTaskBotLoadLevel,
  defaultAvatarForBot,
  defaultHeartbeatContent,
  defaultIdentityContent,
  defaultTaskBotHeartbeatConfig,
  defaultTemplateContent,
  evaluatePersonaCompleteness,
  formatWorklogDateYmd,
  isActiveTaskStatus,
  normalizeTaskBotTagsLenient,
  parseExecutionMode,
  parseMemoryPolicy,
  parseRepoKnowledgePaths,
  parseTaskBotAvatar,
  parseTaskBotHeartbeatConfig,
  publicTaskBotHeartbeatConfig,
  parseTaskBotPermissionMode,
  parseTaskBotProvider,
  parseTaskBotTagsStrict,
  parseTaskBotTemplate,
  parseWebhookEvents,
  parseWorktreeMode,
  slugifyBotId,
  TASKBOT_DEFAULT_TASK_TIMEOUT_MS,
  TASKBOT_HEARTBEAT_MAX_HISTORY,
  TASKBOT_MAX_BOTS,
  TASKBOT_MAX_DAILY_MEMORY_BYTES,
  TASKBOT_MAX_DAILY_MEMORY_DAYS,
  TASKBOT_MAX_HEARTBEAT_BYTES,
  TASKBOT_MAX_HOOK_LOG_ENTRIES,
  TASKBOT_MAX_IDENTITY_BYTES,
  TASKBOT_MAX_KNOWLEDGE_DEPTH,
  TASKBOT_MAX_KNOWLEDGE_FILE_BYTES,
  TASKBOT_MAX_KNOWLEDGE_FILES,
  TASKBOT_MAX_MEMORY_BYTES,
  TASKBOT_MAX_SOUL_BYTES,
  TASKBOT_MAX_TASK_TIMEOUT_MS,
  TASKBOT_MIN_TASK_TIMEOUT_MS,
  TaskBotValidationError,
  type CreateTaskBotInput,
  type TaskBotActivityState,
  type TaskBotActivitySummary,
  type TaskBotChatMessage,
  type TaskBotChatThreadDetail,
  type TaskBotChatThreadSummary,
  type TaskBotConfig,
  type TaskBotCoreFiles,
  type TaskBotDailyMemoryMeta,
  type TaskBotHeartbeatState,
  type TaskBotKnowledgeFileMeta,
  type TaskBotMemoryState,
  type TaskBotPersonaState,
  type TaskBotPublicView,
  type TaskBotSecrets,
  type TaskBotTaskDetail,
  type TaskBotTaskRecord,
  type TaskBotTaskStatus,
  type TaskBotTaskSummary,
  type TaskBotWebhookDeliveryRecord,
  type UpdateTaskBotInput,
} from "./taskbot-types.js";
import { generateTaskBotToken, validateWebhookUrl, type GeneratedTaskBotToken } from "./taskbot-auth.js";

const KNOWLEDGE_ALLOWED_EXTENSIONS = new Set([".md", ".markdown", ".txt", ".json", ".yaml", ".yml", ".csv"]);

async function atomicWriteFile(filePath: string, content: string, mode?: number): Promise<void> {
  await fs.mkdir(path.dirname(filePath), { recursive: true });
  const tmpPath = `${filePath}.${process.pid}.${randomBytes(6).toString("hex")}.tmp`;
  await fs.writeFile(tmpPath, content, { encoding: "utf8", ...(mode !== undefined ? { mode } : {}) });
  if (mode !== undefined) {
    await fs.chmod(tmpPath, mode).catch(() => undefined);
  }
  await fs.rename(tmpPath, filePath);
}

async function readJsonFile<T>(filePath: string): Promise<T | undefined> {
  try {
    const raw = await fs.readFile(filePath, "utf8");
    return JSON.parse(raw) as T;
  } catch (error) {
    if ((error as NodeJS.ErrnoException)?.code === "ENOENT") return undefined;
    throw error;
  }
}

async function readTextOrEmpty(filePath: string): Promise<string> {
  try {
    return await fs.readFile(filePath, "utf8");
  } catch (error) {
    if ((error as NodeJS.ErrnoException)?.code === "ENOENT") return "";
    throw error;
  }
}

function summarizeTask(task: TaskBotTaskRecord): TaskBotTaskSummary {
  return {
    id: task.id,
    botId: task.botId,
    title: task.title,
    status: task.status,
    executionMode: task.executionMode,
    stage: task.stage,
    trigger: task.trigger,
    ...(task.idempotencyKey ? { idempotencyKey: task.idempotencyKey } : {}),
    ...(task.gitBranch ? { gitBranch: task.gitBranch } : {}),
    ...(task.planSummary ? { planSummary: task.planSummary } : {}),
    ...(task.resultSummary ? { resultSummary: task.resultSummary } : {}),
    ...(task.errorMessage ? { errorMessage: task.errorMessage } : {}),
    ...(task.pendingApproval ? { pendingApproval: task.pendingApproval } : {}),
    ...(task.pendingInput ? { pendingInput: task.pendingInput } : {}),
    createdAt: task.createdAt,
    updatedAt: task.updatedAt,
    ...(task.completedAt ? { completedAt: task.completedAt } : {}),
  };
}

function extractDocumentTitle(content: string, fallbackName: string): string {
  for (const line of content.split(/\r?\n/, 20)) {
    const trimmed = line.trim();
    if (!trimmed) continue;
    const heading = trimmed.replace(/^#+\s*/, "").trim();
    if (heading) return heading.slice(0, 120);
  }
  return fallbackName;
}

function normalizeTimeoutMs(value: unknown, fallback: number): number {
  if (value === undefined || value === null || value === "") return fallback;
  const parsed = Number(value);
  if (!Number.isFinite(parsed) || parsed < TASKBOT_MIN_TASK_TIMEOUT_MS || parsed > TASKBOT_MAX_TASK_TIMEOUT_MS) {
    throw new TaskBotValidationError(
      `任务超时时间需在 ${TASKBOT_MIN_TASK_TIMEOUT_MS / 1000} 秒至 ${TASKBOT_MAX_TASK_TIMEOUT_MS / 1000} 秒之间`,
      "taskbot_invalid_timeout",
      400,
    );
  }
  return Math.trunc(parsed);
}

/**
 * 纯文件驱动的 TaskBots 存储层（Orca 风格）：
 * 每个小助手独立目录存放 bot.json、SOUL.md、MEMORY.md、knowledge/、secrets.json 与 tasks/。
 */
export interface TaskBotStoreChangeNotice {
  botId: string;
  updatedAt: string;
  reason: "bot" | "pin" | "deleted" | "task" | "chat" | "model-group";
}

export interface TaskBotModelGroupResolution {
  provider: SessionProvider;
  providerConfigId: string;
  model?: string;
  reasoningEffort?: SessionReasoningEffort | null;
}

function parseDispatchPolicy(value: unknown): TaskBotConfig["groupDispatchPolicy"] {
  const policy = value as NonNullable<TaskBotConfig["groupDispatchPolicy"]>;
  const invalid = () => new TaskBotValidationError("请检查协作群直投开关和白名单（最多 20 个群）",
    "taskbot_invalid_group_dispatch_policy", 400);
  if (typeof policy?.enabled !== "boolean" || !Array.isArray(policy.allowedGroupIds)
    || [policy.autoCallback, policy.wakeSourceBot].some(v => v !== undefined && typeof v !== "boolean")) throw invalid();
  const ids = new Set<string>();
  for (const id of policy.allowedGroupIds) {
    if (typeof id !== "string" || !/^[a-z0-9][a-z0-9_-]{0,63}$/.test(id) || id === "settings") throw invalid();
    ids.add(id);
    if (ids.size > 20) throw invalid();
  }
  const autoCallback = policy.autoCallback !== false;
  return { enabled: policy.enabled, allowedGroupIds: [...ids], autoCallback,
    wakeSourceBot: autoCallback && policy.wakeSourceBot !== false };
}

export class TaskBotStore {
  readonly rootDir: string;
  readonly worktreesDir: string;
  readonly avatarsDir: string;
  private readonly writeLocks = new Map<string, Promise<unknown>>();
  private readonly changeListeners = new Set<(notice: TaskBotStoreChangeNotice) => void>();
  private readonly now: () => Date;
  private readonly getManagedWorkspaceRoot?: () => string | undefined;
  private modelGroupResolver?: (groupId: string) => Promise<TaskBotModelGroupResolution | null>;
  /** O(1) 缓存每个智能体创建时快照固化的托管根目录，保证运行时与历史换盘路由零延迟且不失联。 */
  private readonly managedOutputs = new Set<string>();
  private readonly managedDataRootByBotId = new Map<string, string>();
  /** 兼容历史 chat/index.json 缺失角色或时间戳时的轻量只读回溯缓存，避免重复读取 primary.json。 */
  private readonly chatMetaBackfillCache = new Map<
    string,
    {
      updatedAt: string;
      lastMessagePreview?: string;
      lastMessageRole?: "user" | "assistant";
      lastMessageAt?: string;
    }
  >();

  constructor(
    dataDirectory: string,
    nowOrOptions:
      | (() => Date)
      | { now?: () => Date; getManagedWorkspaceRoot?: () => string | undefined } = () => new Date(),
  ) {
    this.rootDir = path.resolve(dataDirectory, "taskbots");
    this.worktreesDir = path.join(this.rootDir, "_worktrees");
    this.avatarsDir = path.join(this.rootDir, "_avatars");
    if (typeof nowOrOptions === "function") {
      this.now = nowOrOptions;
    } else {
      this.now = nowOrOptions.now ?? (() => new Date());
      this.getManagedWorkspaceRoot = nowOrOptions.getManagedWorkspaceRoot;
    }
  }

  private rememberBotManagedRoot(bot: Pick<TaskBotConfig, "id" | "managedDataRoot" | "managedOutputs"> | undefined): void {
    if (!bot) return;
    if (bot.managedOutputs) this.managedOutputs.add(bot.id);
    else this.managedOutputs.delete(bot.id);
    if (bot.managedDataRoot) {
      this.managedDataRootByBotId.set(bot.id, bot.managedDataRoot);
    } else {
      this.managedDataRootByBotId.delete(bot.id);
    }
  }

  /** 按智能体解析默认产物交付目录（有托管根目录时路由至 `<managedDataRoot>/taskbots/<botId>/outputs`）。 */
  outputsDir(botId: string): string {
    const id = assertValidBotId(botId);
    const managedRoot = this.managedDataRootByBotId.get(id)
      ?? (this.managedOutputs.has(id) ? path.join(path.dirname(this.rootDir), "managed-workspaces") : undefined);
    return managedRoot
      ? path.join(managedRoot, "taskbots", id, "outputs")
      : path.join(this.botDir(id), "outputs");
  }

  /** 从受信任的数据根逐级校验，避免 outputs 或其父目录被软链替换。 */
  async checkedOutputsDir(bot: TaskBotConfig, create = false): Promise<string> {
    const dir = this.outputsDir(bot.id);
    const base = bot.managedDataRoot ?? path.dirname(this.rootDir);
    const parts = path.relative(base, dir).split(path.sep);
    if (parts.includes("..") || path.isAbsolute(path.relative(base, dir))
      || dir.split(path.sep).some(part => part.toLowerCase() === ".gemini")) {
      throw new TaskBotValidationError("交付目录越界", "taskbot_file_path_escape", 403);
    }
    let current = base;
    for (const part of parts) {
      current = path.join(current, part);
      if (create) await fs.mkdir(current).catch(error => {
        if (error.code !== "EEXIST") throw error;
      });
      const stat = await fs.lstat(current).catch(error => {
        if (error.code !== "ENOENT") throw error;
        return undefined;
      });
      if (!stat) throw new TaskBotValidationError("交付目录不存在", "taskbot_file_not_found", 404);
      if (!stat.isDirectory() || stat.isSymbolicLink()) {
        throw new TaskBotValidationError("交付目录非法", "taskbot_file_symlink_not_allowed", 403);
      }
    }
    if (await fs.realpath(dir) !== path.join(await fs.realpath(base), ...parts)) {
      throw new TaskBotValidationError("交付目录越界", "taskbot_file_path_escape", 403);
    }
    return dir;
  }

  /** 按智能体解析 Git worktrees 根目录（老智能体或未自定义时回退 `<dataDir>/taskbots/_worktrees`）。 */
  worktreesDirForBot(botId: string): string {
    const id = assertValidBotId(botId);
    const managedRoot = this.managedDataRootByBotId.get(id);
    return managedRoot
      ? path.join(managedRoot, "taskbots", "_worktrees")
      : this.worktreesDir;
  }

  setModelGroupResolver(resolver: (groupId: string) => Promise<TaskBotModelGroupResolution | null>): void {
    this.modelGroupResolver = resolver;
  }

  onChange(listener: (notice: TaskBotStoreChangeNotice) => void): () => void {
    this.changeListeners.add(listener);
    return () => {
      this.changeListeners.delete(listener);
    };
  }

  private notifyChange(notice: TaskBotStoreChangeNotice): void {
    for (const listener of this.changeListeners) {
      try {
        listener(notice);
      } catch {
        // 单个监听器异常不能影响持久化写盘。
      }
    }
  }

  private async serialized<T>(key: string, fn: () => Promise<T>): Promise<T> {
    const previous = this.writeLocks.get(key) ?? Promise.resolve();
    const next = previous.catch(() => undefined).then(fn);
    this.writeLocks.set(key, next);
    try {
      return await next;
    } finally {
      if (this.writeLocks.get(key) === next) {
        this.writeLocks.delete(key);
      }
    }
  }

  botDir(botId: string): string {
    return path.join(this.rootDir, assertValidBotId(botId));
  }

  knowledgeDir(botId: string): string {
    return path.join(this.botDir(botId), "knowledge");
  }

  memoryDir(botId: string): string {
    return path.join(this.botDir(botId), "memory");
  }

  worklogsDir(botId: string): string {
    return path.join(this.botDir(botId), "worklogs");
  }

  tasksDir(botId: string): string {
    return path.join(this.botDir(botId), "tasks");
  }

  taskDir(botId: string, taskId: string): string {
    return path.join(this.tasksDir(botId), assertValidTaskId(taskId));
  }

  async ensureRoot(): Promise<void> {
    await fs.mkdir(this.rootDir, { recursive: true });
  }

  async listBots(): Promise<TaskBotPublicView[]> {
    await this.ensureRoot();
    const entries = await fs.readdir(this.rootDir, { withFileTypes: true }).catch(() => []);
    const candidateIds: string[] = [];
    for (const entry of entries) {
      if (!entry.isDirectory() || entry.name.startsWith("_") || entry.name.startsWith(".")) {
        continue;
      }
      try {
        candidateIds.push(assertValidBotId(entry.name));
      } catch {
        // 忽略目录中非标准小助手子目录，避免个别损坏文件阻塞列表展示。
      }
    }
    const views = await mapWithConcurrency(candidateIds, 12, async (botId) => {
      try {
        return await this.getBotPublicView(botId);
      } catch {
        return undefined;
      }
    });
    const bots = views
      .filter((view): view is TaskBotPublicView => Boolean(view))
      .map((bot) => ({
        bot,
        pinned: Number(Boolean(bot.pinnedAt)),
        activity: taskBotActivityTime(bot),
        pinTime: privateChatTime(bot.pinnedAt),
        created: privateChatTime(bot.createdAt),
      }))
      .sort((a, b) =>
        b.pinned - a.pinned
        || b.activity - a.activity
        || b.pinTime - a.pinTime
        || b.created - a.created
        || (a.bot.id < b.bot.id ? -1 : a.bot.id > b.bot.id ? 1 : 0),
      )
      .map((entry) => entry.bot);
    return bots;
  }

  async getBot(botId: string): Promise<TaskBotConfig | undefined> {
    const id = assertValidBotId(botId);
    const loaded = await readJsonFile<TaskBotConfig>(path.join(this.botDir(id), "bot.json"));
    if (!loaded) return undefined;
    const normalizedTags = normalizeTaskBotTagsLenient(loaded.tags);
    const { tags: _rawTags, managedDataRoot: rawManagedDataRoot, pinnedAt, ...rest } = loaded;
    // 排除 Date.parse 也会接受的纯数字、无时区日期等非时间戳格式。
    const pinTime = typeof pinnedAt === "string" && /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d+)?(?:Z|[+-]\d{2}:\d{2})$/.test(pinnedAt)
      ? Date.parse(pinnedAt) : NaN;
    const managedDataRoot =
      typeof rawManagedDataRoot === "string" && rawManagedDataRoot.trim() && path.isAbsolute(rawManagedDataRoot.trim())
        ? path.resolve(rawManagedDataRoot.trim())
        : undefined;
    // 兼容早期未保存 avatar / memoryPolicy / heartbeat / tags / managedDataRoot 字段的小助手。
    let normalized: TaskBotConfig = {
      ...rest,
      ...(loaded.groupDispatchPolicy !== undefined ? { groupDispatchPolicy: parseDispatchPolicy(loaded.groupDispatchPolicy) } : {}),
      ...(Number.isFinite(pinTime) ? { pinnedAt: new Date(pinTime).toISOString() } : {}),
      ...(managedDataRoot ? { managedDataRoot } : {}),
      ...(normalizedTags ? { tags: normalizedTags } : {}),
      avatar: parseTaskBotAvatar(loaded.avatar, defaultAvatarForBot(loaded.id)),
      memoryPolicy: parseMemoryPolicy(loaded.memoryPolicy),
      heartbeat: parseTaskBotHeartbeatConfig(loaded.heartbeat, defaultTaskBotHeartbeatConfig()),
    };
    if (normalized.modelGroupId && this.modelGroupResolver) {
      const modelGroup = await this.modelGroupResolver(normalized.modelGroupId);
      if (modelGroup) {
        const { model: _rawModel, ...withoutModel } = normalized;
        normalized = {
          ...withoutModel,
          provider: modelGroup.provider,
          providerConfigId: modelGroup.providerConfigId,
          ...(modelGroup.model ? { model: modelGroup.model } : {}),
          reasoningEffort: modelGroup.reasoningEffort ?? null,
        };
      } else {
        // 分组被外部删除时，读时立即按独立配置处理，避免悬空引用继续锁死编辑和运行。
        const { modelGroupId: _staleGroupId, ...independent } = normalized;
        normalized = independent;
      }
    }
    this.rememberBotManagedRoot(normalized);
    return normalized;
  }

  async requireBot(botId: string): Promise<TaskBotConfig> {
    const bot = await this.getBot(botId);
    if (!bot) {
      throw new TaskBotValidationError("找不到指定的智能体", "taskbot_not_found", 404);
    }
    return bot;
  }

  async getSecrets(botId: string): Promise<TaskBotSecrets> {
    const id = assertValidBotId(botId);
    return (await readJsonFile<TaskBotSecrets>(path.join(this.botDir(id), "secrets.json"))) ?? {};
  }

  async readActivitySummary(botId: string): Promise<TaskBotActivitySummary> {
    const id = assertValidBotId(botId);
    const todayDate = formatWorklogDateYmd(this.now());
    const saved = await readJsonFile<Partial<TaskBotActivityState>>(
      path.join(this.botDir(id), "activity-state.json"),
    ).catch(() => undefined);
    const isToday = saved?.todayDate === todayDate;
    const todayTotal = isToday ? Math.max(0, Number(saved?.todayTotal ?? 0)) : 0;
    const todayFailed = isToday ? Math.max(0, Number(saved?.todayFailed ?? 0)) : 0;
    const todayDurationMs = isToday ? Math.max(0, Number(saved?.todayDurationMs ?? 0)) : 0;
    const rawBySource = isToday && saved?.bySource ? saved.bySource : undefined;
    const bySource = {
      group: Math.max(0, Number(rawBySource?.group ?? 0)),
      chat: Math.max(0, Number(rawBySource?.chat ?? 0)),
      task: Math.max(0, Number(rawBySource?.task ?? 0)),
      heartbeat: Math.max(0, Number(rawBySource?.heartbeat ?? 0)),
    };
    const rawDirectActiveAt =
      saved?.lastDirectActiveAt
      ?? (saved?.lastSource && saved.lastSource !== "group" ? saved.lastActiveAt : undefined);
    const rawDirectSource =
      saved?.lastDirectSource && saved.lastDirectSource !== ("group" as string)
        ? saved.lastDirectSource
        : saved?.lastSource && saved.lastSource !== "group"
          ? saved.lastSource
          : undefined;
    return {
      ...(saved?.lastActiveAt ? { lastActiveAt: saved.lastActiveAt } : {}),
      ...(saved?.lastSource ? { lastSource: saved.lastSource } : {}),
      ...(rawDirectActiveAt ? { lastDirectActiveAt: rawDirectActiveAt } : {}),
      ...(rawDirectSource ? { lastDirectSource: rawDirectSource } : {}),
      ...(saved?.lastSourceTitle ? { lastSourceTitle: saved.lastSourceTitle } : {}),
      todayDate,
      todayTotal,
      todayFailed,
      todayDurationMs,
      bySource,
      loadLevel: computeTaskBotLoadLevel(todayTotal, todayDurationMs),
    };
  }

  private setChatMetaBackfillCache(
    botId: string,
    entry: {
      updatedAt: string;
      lastMessagePreview?: string;
      lastMessageRole?: "user" | "assistant";
      lastMessageAt?: string;
    },
  ): void {
    this.chatMetaBackfillCache.delete(botId);
    this.chatMetaBackfillCache.set(botId, entry);
    if (this.chatMetaBackfillCache.size > 256) {
      const oldestKey = this.chatMetaBackfillCache.keys().next().value;
      if (oldestKey) this.chatMetaBackfillCache.delete(oldestKey);
    }
  }

  private async resolvePrimaryChatMeta(
    botId: string,
    primarySummary: TaskBotChatThreadSummary | undefined,
  ): Promise<{
    lastMessagePreview?: string;
    lastMessageRole?: "user" | "assistant";
    lastMessageAt?: string;
  }> {
    if (!primarySummary || primarySummary.messageCount <= 0) {
      return {};
    }
    // 新版本索引已直接携带 preview/role/at，零开销跳过 primary.json 大文件读取。
    if (primarySummary.lastMessageRole && privateChatTime(primarySummary.lastMessageAt)) {
      return {
        ...(primarySummary.lastMessagePreview ? { lastMessagePreview: primarySummary.lastMessagePreview } : {}),
        lastMessageRole: primarySummary.lastMessageRole,
        lastMessageAt: primarySummary.lastMessageAt,
      };
    }
    const cached = this.chatMetaBackfillCache.get(botId);
    if (cached && cached.updatedAt === primarySummary.updatedAt) {
      return {
        ...(cached.lastMessagePreview ? { lastMessagePreview: cached.lastMessagePreview } : {}),
        ...(cached.lastMessageRole ? { lastMessageRole: cached.lastMessageRole } : {}),
        ...(cached.lastMessageAt ? { lastMessageAt: cached.lastMessageAt } : {}),
      };
    }

    const detail = await this.getChatThread(botId, primarySummary.id).catch(() => undefined);
    const last = detail?.messages?.[detail.messages.length - 1];
    // 旧索引计数可能滞后，空线程不能借用索引更新时间或旧预览，也不缓存临时读取失败。
    if (!last) return {};
    const resolvedPreview = formatChatMessagePreview(last);
    const resolvedRole = last.role;
    const resolvedAt = last.createdAt;
    const entry = {
      updatedAt: primarySummary.updatedAt,
      ...(resolvedPreview ? { lastMessagePreview: resolvedPreview } : {}),
      ...(resolvedRole ? { lastMessageRole: resolvedRole } : {}),
      ...(privateChatTime(resolvedAt) ? { lastMessageAt: resolvedAt } : {}),
    };
    this.setChatMetaBackfillCache(botId, entry);
    return {
      ...(entry.lastMessagePreview ? { lastMessagePreview: entry.lastMessagePreview } : {}),
      ...(entry.lastMessageRole ? { lastMessageRole: entry.lastMessageRole } : {}),
      ...(entry.lastMessageAt ? { lastMessageAt: entry.lastMessageAt } : {}),
    };
  }

  async getBotPublicView(botId: string): Promise<TaskBotPublicView | undefined> {
    const bot = await this.getBot(botId);
    if (!bot) return undefined;
    const [secrets, taskIndex, knowledgeFiles, personaState, heartbeatState, activitySummary, chatIndex] = await Promise.all([
      this.getSecrets(bot.id),
      this.readTaskIndex(bot.id),
      this.listKnowledgeFiles(bot.id),
      this.readPersonaState(bot.id, bot.name),
      this.readHeartbeatState(bot.id),
      this.readActivitySummary(bot.id),
      readJsonFile<TaskBotChatThreadSummary[]>(path.join(this.chatDir(bot.id), "index.json")).catch(() => undefined),
    ]);
    const primarySummary = Array.isArray(chatIndex) && chatIndex.length > 0
      ? (chatIndex.find((item) => item?.id === "primary") ?? chatIndex[0])
      : undefined;
    const chatMeta = await this.resolvePrimaryChatMeta(bot.id, primarySummary);

    let activeTasks = 0;
    let awaitingConfirmation = 0;
    let pendingTaskApprovalCount = 0;
    let pendingTaskInputCount = 0;
    let firstActiveTask: TaskBotTaskSummary | undefined;
    let firstAwaitingTask: TaskBotTaskSummary | undefined;
    for (const item of taskIndex) {
      if (isActiveTaskStatus(item.status)) {
        activeTasks += 1;
        if (!firstActiveTask) firstActiveTask = item;
      }
      if (item.status === "awaiting_confirmation") {
        awaitingConfirmation += 1;
        if (!firstAwaitingTask) firstAwaitingTask = item;
      }
      if (item.status === "waiting_approval") {
        pendingTaskApprovalCount += 1;
      }
      if (item.status === "waiting_input") {
        pendingTaskInputCount += 1;
      }
    }
    const runningChatCount = primarySummary?.status === "running" ? 1 : 0;
    const pendingApprovalCount =
      (primarySummary?.status === "waiting_approval" ? 1 : 0) + pendingTaskApprovalCount;
    const pendingInputCount =
      (primarySummary?.status === "waiting_input" ? 1 : 0) + pendingTaskInputCount;

    const pendingConfirmSummary = firstAwaitingTask
      ? (summarizeSingleLineText(firstAwaitingTask.planSummary || firstAwaitingTask.title) ?? "等待确认方案")
      : undefined;
    const activeSummary = resolveStoreActiveSummary(primarySummary, firstActiveTask, heartbeatState);

    return {
      ...bot,
      pinned: Boolean(bot.pinnedAt),
      skills: Array.isArray(bot.skills) ? bot.skills : [],
      memoryPolicy: parseMemoryPolicy(bot.memoryPolicy),
      heartbeat: publicTaskBotHeartbeatConfig(bot.heartbeat),
      heartbeatState,
      personaState,
      ...(activitySummary.lastDirectActiveAt ? { lastActiveAt: activitySummary.lastDirectActiveAt } : {}),
      ...(chatMeta.lastMessagePreview ? { lastMessagePreview: chatMeta.lastMessagePreview } : {}),
      ...(chatMeta.lastMessageRole ? { lastMessageRole: chatMeta.lastMessageRole } : {}),
      ...(chatMeta.lastMessageAt ? { lastMessageAt: chatMeta.lastMessageAt } : {}),
      ...(activeSummary ? { activeSummary } : {}),
      ...(pendingConfirmSummary ? { pendingConfirmSummary } : {}),
      activitySummary,
      hasHookToken: Boolean(secrets.hookTokenHash),
      ...(secrets.hookTokenPrefix ? { hookTokenPrefix: secrets.hookTokenPrefix } : {}),
      ...(secrets.hookTokenUpdatedAt ? { hookTokenUpdatedAt: secrets.hookTokenUpdatedAt } : {}),
      hasWebhookSecret: Boolean(secrets.webhookSecret),
      stats: {
        totalTasks: taskIndex.length,
        activeTasks,
        awaitingConfirmation,
        runningScheduleCount: 0,
        runningChatCount,
        pendingApprovalCount,
        pendingInputCount,
        knowledgeFileCount: knowledgeFiles.length,
      },
    };
  }

  async createBot(
    input: CreateTaskBotInput,
    options: { validateWorkspacePath?: (workspacePath: string) => void; suppressNotify?: boolean } = {},
  ): Promise<{ bot: TaskBotPublicView; hookToken: string }> {
    await this.ensureRoot();
    const existing = await this.listBots();
    if (existing.length >= TASKBOT_MAX_BOTS) {
      throw new TaskBotValidationError(`智能体数量已达上限（${TASKBOT_MAX_BOTS}）`, "taskbot_capacity_reached", 409);
    }
    const name = typeof input.name === "string" ? input.name.trim() : "";
    if (!name || name.length > 80) {
      throw new TaskBotValidationError("智能体名称不能为空且不超过 80 个字符", "taskbot_invalid_name", 400);
    }
    const id = input.id?.trim() ? assertValidBotId(input.id) : await this.allocateUniqueBotId(name);
    if (await this.getBot(id)) {
      throw new TaskBotValidationError(`智能体标识 ${id} 已存在`, "taskbot_already_exists", 409);
    }

    const workspacePath = input.workspacePath?.trim() ? path.normalize(input.workspacePath.trim()) : undefined;
    if (workspacePath) {
      options.validateWorkspacePath?.(workspacePath);
    }

    const webhookUrl = input.webhook?.url?.trim() ? validateWebhookUrl(input.webhook.url) : undefined;
    const webhookEnabled = Boolean(input.webhook?.enabled && webhookUrl);
    const nowIso = this.now().toISOString();
    const template = parseTaskBotTemplate(input.template, "dev-assistant");
    const defaults = defaultTemplateContent(template, name);
    const identity = typeof input.identity === "string" && input.identity.trim() ? input.identity : defaults.identity;
    const soul = typeof input.soul === "string" && input.soul.trim() ? input.soul : defaults.soul;
    const memory = typeof input.memory === "string" ? input.memory : defaults.memory;
    const heartbeatMarkdown = typeof input.heartbeatMarkdown === "string"
      ? input.heartbeatMarkdown
      : defaultHeartbeatContent(name);
    this.assertCoreFileSizes(identity, soul, memory, heartbeatMarkdown);

    // 前置校验所有待写入的静态知识库文件，防止中途报错留下半成品智能体目录。
    const normalizedKnowledgeFiles: Array<{ relativePath: string; absolutePath: string; content: string }> = [];
    if (Array.isArray(input.knowledgeFiles) && input.knowledgeFiles.length > 0) {
      if (input.knowledgeFiles.length > TASKBOT_MAX_KNOWLEDGE_FILES) {
        throw new TaskBotValidationError(
          `单个智能体知识库最多包含 ${TASKBOT_MAX_KNOWLEDGE_FILES} 篇文档`,
          "taskbot_knowledge_limit_reached",
          409,
        );
      }
      const seenPaths = new Set<string>();
      for (const item of input.knowledgeFiles) {
        if (!item || typeof item !== "object" || typeof item.path !== "string" || typeof item.content !== "string") {
          throw new TaskBotValidationError("知识库文件条目必须包含 path 与 content 字符串", "taskbot_invalid_knowledge_path", 400);
        }
        const resolved = this.resolveKnowledgeFilePath(id, item.path);
        const bytes = Buffer.byteLength(item.content, "utf8");
        if (bytes > TASKBOT_MAX_KNOWLEDGE_FILE_BYTES) {
          throw new TaskBotValidationError(
            `单篇知识库文档不能超过 ${TASKBOT_MAX_KNOWLEDGE_FILE_BYTES / 1024} KiB`,
            "taskbot_knowledge_too_large",
            413,
          );
        }
        if (!seenPaths.has(resolved.relativePath)) {
          seenPaths.add(resolved.relativePath);
          normalizedKnowledgeFiles.push({
            relativePath: resolved.relativePath,
            absolutePath: resolved.absolutePath,
            content: item.content,
          });
        }
      }
    }

    const rawSourceTemplateId =
      typeof input.sourceTemplateId === "string" && input.sourceTemplateId.trim()
        ? input.sourceTemplateId.trim().slice(0, 64)
        : typeof input.roleTemplateId === "string" && input.roleTemplateId.trim()
          ? input.roleTemplateId.trim().slice(0, 64)
          : undefined;

    const parsedTags = parseTaskBotTagsStrict(input.tags);
    const rawManagedRoot = this.getManagedWorkspaceRoot?.()?.trim();
    const managedDataRoot = rawManagedRoot ? path.resolve(rawManagedRoot) : undefined;
    const isOfficeDefault = input.systemRole === "office_default";
    const effectiveWorkspacePath = isOfficeDefault ? undefined : workspacePath;
    const config: TaskBotConfig = {
      id,
      name,
      description: typeof input.description === "string" ? input.description.trim().slice(0, 400) : "",
      avatar: parseTaskBotAvatar(input.avatar, defaultAvatarForBot(id, template)),
      enabled: input.enabled !== false,
      ...(rawSourceTemplateId ? { sourceTemplateId: rawSourceTemplateId } : {}),
      ...(isOfficeDefault ? { systemRole: "office_default" as const } : {}),
      ...(managedDataRoot ? { managedDataRoot } : {}),
      ...(isOfficeDefault || (!effectiveWorkspacePath && !managedDataRoot) ? { managedOutputs: true as const } : {}),
      executionMode: parseExecutionMode(input.executionMode, template === "qa-analyst" ? "direct" : "plan-then-execute"),
      ...(effectiveWorkspacePath ? { workspacePath: effectiveWorkspacePath } : {}),
      worktreeMode: isOfficeDefault ? "direct" : parseWorktreeMode(input.worktreeMode, "isolated"),
      repoKnowledgePaths: parseRepoKnowledgePaths(input.repoKnowledgePaths),
      ...(parsedTags ? { tags: parsedTags } : {}),
      skills: isOfficeDefault ? [] : parseTaskBotSkills(input.skills),
      provider: parseTaskBotProvider(input.provider, "codex"),
      ...(input.providerConfigId?.trim() ? { providerConfigId: input.providerConfigId.trim().slice(0, 160) } : {}),
      ...(input.model?.trim() ? { model: input.model.trim().slice(0, 160) } : {}),
      ...(input.reasoningEffort !== undefined ? { reasoningEffort: input.reasoningEffort } : {}),
      permissionMode: isOfficeDefault ? "auto" : parseTaskBotPermissionMode(input.permissionMode, "auto"),
      taskTimeoutMs: normalizeTimeoutMs(input.taskTimeoutMs, TASKBOT_DEFAULT_TASK_TIMEOUT_MS),
      memoryPolicy: parseMemoryPolicy(input.memoryPolicy),
      ...(input.groupDispatchPolicy !== undefined ? { groupDispatchPolicy: parseDispatchPolicy(input.groupDispatchPolicy) } : {}),
      heartbeat: parseTaskBotHeartbeatConfig(input.heartbeat, defaultTaskBotHeartbeatConfig()),
      webhook: {
        enabled: webhookEnabled,
        ...(webhookUrl ? { url: webhookUrl } : {}),
        events: parseWebhookEvents(input.webhook?.events),
      },
      createdAt: nowIso,
      updatedAt: nowIso,
    };

    const generated = generateTaskBotToken();
    const secrets: TaskBotSecrets = {
      hookTokenHash: generated.hash,
      hookTokenPrefix: generated.prefix,
      hookTokenUpdatedAt: nowIso,
      ...(input.webhookSecret?.trim() ? { webhookSecret: input.webhookSecret.trim().slice(0, 256) } : {}),
    };

    const dir = this.botDir(id);
    await fs.mkdir(path.join(dir, "knowledge"), { recursive: true });
    await fs.mkdir(path.join(dir, "memory"), { recursive: true });
    await fs.mkdir(path.join(dir, "tasks"), { recursive: true });
    const hasCustomReadme = normalizedKnowledgeFiles.some((f) => f.relativePath.toLowerCase() === "readme.md");
    await Promise.all([
      atomicWriteFile(path.join(dir, "bot.json"), `${JSON.stringify(config, null, 2)}\n`),
      atomicWriteFile(path.join(dir, "IDENTITY.md"), identity),
      atomicWriteFile(path.join(dir, "SOUL.md"), soul),
      atomicWriteFile(path.join(dir, "MEMORY.md"), memory),
      atomicWriteFile(path.join(dir, "HEARTBEAT.md"), heartbeatMarkdown),
      ...(!hasCustomReadme ? [atomicWriteFile(path.join(dir, "knowledge", "README.md"), defaults.readme)] : []),
      ...normalizedKnowledgeFiles.map((file) => atomicWriteFile(file.absolutePath, file.content)),
      atomicWriteFile(path.join(dir, "secrets.json"), `${JSON.stringify(secrets, null, 2)}\n`, 0o600),
      atomicWriteFile(path.join(dir, "tasks", "index.json"), "[]\n"),
    ]);

    this.rememberBotManagedRoot(config);
    const view = (await this.getBotPublicView(id))!;
    this.notifyChange({ botId: id, updatedAt: nowIso, reason: "bot" });
    return { bot: view, hookToken: generated.token };
  }

  setBotPinned(botId: string, pinned: boolean): Promise<TaskBotPublicView> {
    return this.updateBot(botId, { pinned });
  }

  async updateBot(
    botId: string,
    patch: UpdateTaskBotInput,
    options: { validateWorkspacePath?: (workspacePath: string) => void; suppressNotify?: boolean } = {},
  ): Promise<TaskBotPublicView> {
    const id = assertValidBotId(botId);
    return await this.serialized(`bot:${id}`, async () => {
      const current = await this.requireBot(id);
      const next: TaskBotConfig = { ...current, webhook: { ...current.webhook } };

      if (patch.pinned !== undefined && typeof patch.pinned !== "boolean") {
        throw new TaskBotValidationError("pinned 必须是布尔值", "taskbot_invalid_pinned", 400);
      }
      if (patch.name !== undefined) {
        const name = patch.name.trim();
        if (!name || name.length > 80) {
          throw new TaskBotValidationError("智能体名称不能为空且不超过 80 个字符", "taskbot_invalid_name", 400);
        }
        next.name = name;
      }
      if (patch.description !== undefined) {
        next.description = patch.description.trim().slice(0, 400);
      }
      if (patch.avatar !== undefined) {
        next.avatar = parseTaskBotAvatar(patch.avatar, current.avatar);
      }
      if (patch.enabled !== undefined) {
        next.enabled = Boolean(patch.enabled);
      }
      if (patch.executionMode !== undefined) {
        next.executionMode = parseExecutionMode(patch.executionMode, current.executionMode);
      }
      if (patch.workspacePath !== undefined) {
        if (patch.workspacePath === null || !patch.workspacePath.trim()) {
          delete next.workspacePath;
        } else {
          const normalized = path.normalize(patch.workspacePath.trim());
          options.validateWorkspacePath?.(normalized);
          next.workspacePath = normalized;
        }
      }
      if (patch.worktreeMode !== undefined) {
        next.worktreeMode = parseWorktreeMode(patch.worktreeMode, current.worktreeMode);
      }
      if (patch.repoKnowledgePaths !== undefined) {
        next.repoKnowledgePaths = parseRepoKnowledgePaths(patch.repoKnowledgePaths);
      }
      if (patch.tags !== undefined) {
        const parsedTags = parseTaskBotTagsStrict(patch.tags);
        if (parsedTags) {
          next.tags = parsedTags;
        } else {
          delete next.tags;
        }
      }
      if (patch.skills !== undefined) {
        next.skills = parseTaskBotSkills(patch.skills);
      }
      if (patch.provider !== undefined) {
        next.provider = parseTaskBotProvider(patch.provider, current.provider);
      }
      if (patch.providerConfigId !== undefined) {
        if (!patch.providerConfigId || !patch.providerConfigId.trim()) delete next.providerConfigId;
        else next.providerConfigId = patch.providerConfigId.trim().slice(0, 160);
      }
      if (patch.model !== undefined) {
        if (!patch.model || !patch.model.trim()) delete next.model;
        else next.model = patch.model.trim().slice(0, 160);
      }
      if (patch.reasoningEffort !== undefined) {
        next.reasoningEffort = patch.reasoningEffort;
      }
      if (patch.modelGroupId !== undefined) {
        if (patch.modelGroupId === null || !String(patch.modelGroupId).trim()) delete next.modelGroupId;
        else next.modelGroupId = String(patch.modelGroupId).trim().slice(0, 80);
      }
      if (patch.permissionMode !== undefined) {
        next.permissionMode = parseTaskBotPermissionMode(patch.permissionMode, current.permissionMode);
      }
      if (patch.taskTimeoutMs !== undefined) {
        next.taskTimeoutMs = normalizeTimeoutMs(patch.taskTimeoutMs, current.taskTimeoutMs);
      }
      if (patch.memoryPolicy !== undefined) {
        next.memoryPolicy = parseMemoryPolicy(patch.memoryPolicy, parseMemoryPolicy(current.memoryPolicy));
      }
      if (patch.groupDispatchPolicy !== undefined) next.groupDispatchPolicy = parseDispatchPolicy(patch.groupDispatchPolicy);
      if (patch.heartbeat !== undefined) {
        next.heartbeat = parseTaskBotHeartbeatConfig(
          patch.heartbeat,
          parseTaskBotHeartbeatConfig(current.heartbeat, defaultTaskBotHeartbeatConfig()),
        );
      }
      if (patch.webhook !== undefined) {
        if (patch.webhook.url !== undefined) {
          const rawUrl = patch.webhook.url.trim();
          if (!rawUrl) {
            delete next.webhook.url;
          } else {
            next.webhook.url = validateWebhookUrl(rawUrl);
          }
        }
        if (patch.webhook.events !== undefined) {
          next.webhook.events = parseWebhookEvents(patch.webhook.events);
        }
        if (patch.webhook.enabled !== undefined) {
          next.webhook.enabled = Boolean(patch.webhook.enabled && next.webhook.url);
        } else if (!next.webhook.url) {
          next.webhook.enabled = false;
        }
      }

      // 混合 PATCH 仅提交一次。单独切换置顶不计入活跃时间，重试不写盘也不广播。
      const pinChanged = patch.pinned !== undefined && patch.pinned !== Boolean(current.pinnedAt);
      const configChanged = patch.pinned === undefined || patch.webhookSecret !== undefined || !isDeepStrictEqual(current, next);
      if (!pinChanged && !configChanged) return (await this.getBotPublicView(id))!;
      const nowIso = this.now().toISOString();
      if (pinChanged) {
        if (patch.pinned) next.pinnedAt = nowIso;
        else delete next.pinnedAt;
      }
      if (configChanged) next.updatedAt = nowIso;
      await atomicWriteFile(path.join(this.botDir(id), "bot.json"), `${JSON.stringify(next, null, 2)}\n`);

      if (patch.webhookSecret !== undefined) {
        const secrets = await this.getSecrets(id);
        if (patch.webhookSecret === null || !patch.webhookSecret.trim()) {
          delete secrets.webhookSecret;
        } else {
          secrets.webhookSecret = patch.webhookSecret.trim().slice(0, 256);
        }
        await atomicWriteFile(path.join(this.botDir(id), "secrets.json"), `${JSON.stringify(secrets, null, 2)}\n`, 0o600);
      }

      this.rememberBotManagedRoot(next);
      const view = (await this.getBotPublicView(id))!;
      if (!options.suppressNotify) this.notifyChange({ botId: id, updatedAt: nowIso, reason: pinChanged ? "pin" : "bot" });
      return view;
    });
  }

  /** 批量模型分组写穿完成后只发一条聚合通知，避免逐成员刷新列表。 */
  notifyModelGroupChange(groupId: string): void {
    this.notifyChange({ botId: "*", updatedAt: this.now().toISOString(), reason: "model-group" });
  }

  async deleteBot(botId: string): Promise<void> {
    const id = assertValidBotId(botId);
    await this.serialized(`bot:${id}`, async () => {
      const existing = await this.requireBot(id);
      if (existing.managedOutputs && !existing.managedDataRoot) {
        const dir = await this.checkedOutputsDir(existing).catch(error => {
          if (error instanceof TaskBotValidationError && error.statusCode === 404) return undefined;
          throw error;
        });
        if (dir) await fs.rm(dir, { recursive: true, force: true });
      }
      this.managedOutputs.delete(id);
      await fs.rm(this.botDir(id), { recursive: true, force: true });
      if (existing.managedDataRoot) {
        await fs.rm(path.join(existing.managedDataRoot, "taskbots", id), {
          recursive: true,
          force: true,
        }).catch(() => undefined);
      }
      this.managedDataRootByBotId.delete(id);
      this.chatMetaBackfillCache.delete(id);
    });
    this.notifyChange({ botId: id, updatedAt: this.now().toISOString(), reason: "deleted" });
  }

  async rotateHookToken(botId: string): Promise<{ token: GeneratedTaskBotToken; bot: TaskBotPublicView }> {
    const id = assertValidBotId(botId);
    return await this.serialized(`bot:${id}`, async () => {
      await this.requireBot(id);
      const secrets = await this.getSecrets(id);
      const generated = generateTaskBotToken();
      secrets.hookTokenHash = generated.hash;
      secrets.hookTokenPrefix = generated.prefix;
      secrets.hookTokenUpdatedAt = this.now().toISOString();
      await atomicWriteFile(path.join(this.botDir(id), "secrets.json"), `${JSON.stringify(secrets, null, 2)}\n`, 0o600);
      const bot = (await this.getBotPublicView(id))!;
      return { token: generated, bot };
    });
  }

  async readMemoryState(botId: string): Promise<TaskBotMemoryState> {
    const id = assertValidBotId(botId);
    const saved = await readJsonFile<Partial<TaskBotMemoryState>>(path.join(this.memoryDir(id), "state.json"));
    const dailyLogs = await this.listDailyMemoryLogs(id).catch(() => []);
    return {
      ...(saved?.lastExtractedAt ? { lastExtractedAt: saved.lastExtractedAt } : {}),
      lastExtractedCount: Number(saved?.lastExtractedCount ?? 0),
      ...(saved?.lastExtractedSummary ? { lastExtractedSummary: saved.lastExtractedSummary } : {}),
      ...(saved?.lastPersonaExtractedAt ? { lastPersonaExtractedAt: saved.lastPersonaExtractedAt } : {}),
      bootstrapStatus: saved?.bootstrapStatus === "completed" || saved?.bootstrapStatus === "dismissed"
        ? saved.bootstrapStatus
        : "pending",
      dailyLogCount: dailyLogs.length,
    };
  }

  async updateMemoryState(
    botId: string,
    updater: (current: TaskBotMemoryState) => Partial<TaskBotMemoryState>,
  ): Promise<TaskBotMemoryState> {
    const id = assertValidBotId(botId);
    return await this.serialized(`memory-state:${id}`, async () => {
      await this.requireBot(id);
      const current = await this.readMemoryState(id);
      const patch = updater(current);
      const next: TaskBotMemoryState = {
        ...current,
        ...patch,
      };
      await atomicWriteFile(path.join(this.memoryDir(id), "state.json"), `${JSON.stringify(next, null, 2)}\n`);
      return next;
    });
  }

  async readPersonaState(botId: string, botName?: string): Promise<TaskBotPersonaState> {
    const id = assertValidBotId(botId);
    const dir = this.botDir(id);
    const [rawIdentity, soul, state] = await Promise.all([
      readTextOrEmpty(path.join(dir, "IDENTITY.md")),
      readTextOrEmpty(path.join(dir, "SOUL.md")),
      this.readMemoryState(id).catch((): TaskBotMemoryState => ({
        lastExtractedCount: 0,
        bootstrapStatus: "pending",
        dailyLogCount: 0,
      })),
    ]);
    const identity = rawIdentity || defaultIdentityContent(botName || id, "blank");
    return evaluatePersonaCompleteness(identity, soul, state.bootstrapStatus, state.lastPersonaExtractedAt);
  }

  async listDailyMemoryLogs(botId: string): Promise<TaskBotDailyMemoryMeta[]> {
    const id = assertValidBotId(botId);
    const dir = this.memoryDir(id);
    const entries = await fs.readdir(dir, { withFileTypes: true }).catch(() => []);
    const logs: TaskBotDailyMemoryMeta[] = [];
    for (const entry of entries) {
      if (!entry.isFile()) continue;
      const match = entry.name.match(/^(\d{4}-\d{2}-\d{2})\.md$/);
      if (!match) continue;
      const stat = await fs.stat(path.join(dir, entry.name)).catch(() => undefined);
      if (!stat) continue;
      logs.push({
        date: match[1]!,
        sizeBytes: stat.size,
        updatedAt: stat.mtime.toISOString(),
      });
    }
    logs.sort((a, b) => b.date.localeCompare(a.date));
    return logs.slice(0, TASKBOT_MAX_DAILY_MEMORY_DAYS);
  }

  async readDailyMemoryLog(botId: string, date: string): Promise<{ date: string; content: string; sizeBytes: number }> {
    const id = assertValidBotId(botId);
    await this.requireBot(id);
    const cleanDate = date.trim();
    if (!/^\d{4}-\d{2}-\d{2}$/.test(cleanDate)) {
      throw new TaskBotValidationError("日期格式不正确（应为 YYYY-MM-DD）", "taskbot_invalid_daily_date", 400);
    }
    const filePath = path.join(this.memoryDir(id), `${cleanDate}.md`);
    const content = await readTextOrEmpty(filePath);
    if (!content) {
      throw new TaskBotValidationError("找不到指定日期的记忆流水", "taskbot_daily_memory_not_found", 404);
    }
    return { date: cleanDate, content, sizeBytes: Buffer.byteLength(content, "utf8") };
  }

  /** 参考 Orca 每日流水日志策略：追加当天提炼记录，单日受 64 KiB 限制且最多保留 60 天。 */
  async appendDailyMemory(botId: string, date: string, entryMarkdown: string): Promise<void> {
    const id = assertValidBotId(botId);
    if (!/^\d{4}-\d{2}-\d{2}$/.test(date) || !entryMarkdown.trim()) return;
    await this.serialized(`daily-memory:${id}`, async () => {
      await this.requireBot(id);
      const dir = this.memoryDir(id);
      await fs.mkdir(dir, { recursive: true });
      const filePath = path.join(dir, `${date}.md`);
      const existing = await readTextOrEmpty(filePath);
      const header = existing.trim() ? existing.trimEnd() : `# ${date} 记忆流水`;
      let merged = `${header}\n\n${entryMarkdown.trim()}\n`;
      if (Buffer.byteLength(merged, "utf8") > TASKBOT_MAX_DAILY_MEMORY_BYTES) {
        // 超出单日预算时保留头部标题与最新段落，防止无限膨胀。
        const tailBudget = Math.max(4096, TASKBOT_MAX_DAILY_MEMORY_BYTES - 256);
        const tail = Buffer.from(merged, "utf8").subarray(-tailBudget).toString("utf8");
        const firstBreak = tail.indexOf("\n\n");
        merged = `# ${date} 记忆流水\n\n…（当日较早记录已裁剪）\n\n${firstBreak >= 0 ? tail.slice(firstBreak + 2) : tail}`;
      }
      await atomicWriteFile(filePath, merged);
      // 自动清理超过 60 天的最旧日志
      const logs = await this.listDailyMemoryLogs(id).catch(() => []);
      if (logs.length > TASKBOT_MAX_DAILY_MEMORY_DAYS) {
        for (const stale of logs.slice(TASKBOT_MAX_DAILY_MEMORY_DAYS)) {
          await fs.unlink(path.join(dir, `${stale.date}.md`)).catch(() => undefined);
        }
      }
    });
  }

  async readHeartbeatState(botId: string): Promise<TaskBotHeartbeatState> {
    const id = assertValidBotId(botId);
    const saved = await readJsonFile<Partial<TaskBotHeartbeatState>>(
      path.join(this.botDir(id), "heartbeat-state.json"),
    );
    return {
      running: Boolean(saved?.running),
      ...(saved?.currentRunId ? { currentRunId: saved.currentRunId } : {}),
      ...(saved?.currentStartedAt ? { currentStartedAt: saved.currentStartedAt } : {}),
      ...(saved?.nextRunAt ? { nextRunAt: saved.nextRunAt } : {}),
      ...(saved?.lastRunAt ? { lastRunAt: saved.lastRunAt } : {}),
      ...(saved?.lastStatus ? { lastStatus: saved.lastStatus } : {}),
      ...(saved?.lastSummary ? { lastSummary: saved.lastSummary } : {}),
      consecutiveFailures: Math.max(0, Number(saved?.consecutiveFailures ?? 0)),
      ...(saved?.autoPausedReason ? { autoPausedReason: saved.autoPausedReason } : {}),
      recentRuns: Array.isArray(saved?.recentRuns)
        ? saved.recentRuns.slice(0, TASKBOT_HEARTBEAT_MAX_HISTORY)
        : [],
    };
  }

  async updateHeartbeatState(
    botId: string,
    updater: (current: TaskBotHeartbeatState) => TaskBotHeartbeatState,
  ): Promise<TaskBotHeartbeatState> {
    const id = assertValidBotId(botId);
    return await this.serialized(`heartbeat-state:${id}`, async () => {
      await this.requireBot(id);
      const current = await this.readHeartbeatState(id);
      const next = updater(current);
      const normalized: TaskBotHeartbeatState = {
        ...next,
        recentRuns: (next.recentRuns ?? []).slice(0, TASKBOT_HEARTBEAT_MAX_HISTORY),
      };
      await atomicWriteFile(
        path.join(this.botDir(id), "heartbeat-state.json"),
        `${JSON.stringify(normalized, null, 2)}\n`,
      );
      return normalized;
    });
  }

  async readCoreFiles(botId: string): Promise<TaskBotCoreFiles> {
    const id = assertValidBotId(botId);
    const bot = await this.requireBot(id);
    const dir = this.botDir(id);
    const [rawIdentity, soul, memory, rawHeartbeat, memoryState, dailyLogs] = await Promise.all([
      readTextOrEmpty(path.join(dir, "IDENTITY.md")),
      readTextOrEmpty(path.join(dir, "SOUL.md")),
      readTextOrEmpty(path.join(dir, "MEMORY.md")),
      readTextOrEmpty(path.join(dir, "HEARTBEAT.md")),
      this.readMemoryState(id),
      this.listDailyMemoryLogs(id),
    ]);
    const identity = rawIdentity || defaultIdentityContent(bot.name, "blank");
    const heartbeat = rawHeartbeat || defaultHeartbeatContent(bot.name);
    const personaState = evaluatePersonaCompleteness(
      identity,
      soul,
      memoryState.bootstrapStatus,
      memoryState.lastPersonaExtractedAt,
    );
    return {
      identity,
      soul,
      memory,
      heartbeat,
      identityBytes: Buffer.byteLength(identity, "utf8"),
      soulBytes: Buffer.byteLength(soul, "utf8"),
      memoryBytes: Buffer.byteLength(memory, "utf8"),
      heartbeatBytes: Buffer.byteLength(heartbeat, "utf8"),
      maxIdentityBytes: TASKBOT_MAX_IDENTITY_BYTES,
      maxSoulBytes: TASKBOT_MAX_SOUL_BYTES,
      maxMemoryBytes: TASKBOT_MAX_MEMORY_BYTES,
      maxHeartbeatBytes: TASKBOT_MAX_HEARTBEAT_BYTES,
      personaState,
      memoryState: { ...memoryState, dailyLogCount: dailyLogs.length },
      dailyLogs: dailyLogs.slice(0, 14),
    };
  }

  async writeCoreFiles(
    botId: string,
    patch: { identity?: string; soul?: string; memory?: string; heartbeat?: string },
  ): Promise<TaskBotCoreFiles> {
    const id = assertValidBotId(botId);
    // 人设保存也会回写 bot.json，必须与置顶及配置更新串行，防止覆盖新配置。
    return await this.serialized(`bot:${id}`, async () => {
      const bot = await this.requireBot(id);
      const current = await this.readCoreFiles(id);
      const nextIdentity = patch.identity !== undefined ? patch.identity : current.identity;
      const nextSoul = patch.soul !== undefined ? patch.soul : current.soul;
      const nextMemory = patch.memory !== undefined ? patch.memory : current.memory;
      const nextHeartbeat = patch.heartbeat !== undefined ? patch.heartbeat : current.heartbeat;
      this.assertCoreFileSizes(nextIdentity, nextSoul, nextMemory, nextHeartbeat);

      const dir = this.botDir(id);
      if (patch.identity !== undefined) {
        await atomicWriteFile(path.join(dir, "IDENTITY.md"), nextIdentity);
      }
      if (patch.soul !== undefined) {
        await atomicWriteFile(path.join(dir, "SOUL.md"), nextSoul);
      }
      if (patch.memory !== undefined) {
        await atomicWriteFile(path.join(dir, "MEMORY.md"), nextMemory);
      }
      if (patch.heartbeat !== undefined) {
        await atomicWriteFile(path.join(dir, "HEARTBEAT.md"), nextHeartbeat);
      }
      if (patch.identity !== undefined || patch.soul !== undefined) {
        const evaluated = evaluatePersonaCompleteness(nextIdentity, nextSoul, current.memoryState.bootstrapStatus);
        await this.updateMemoryState(id, (state) => ({
          ...state,
          lastPersonaExtractedAt: this.now().toISOString(),
          bootstrapStatus: evaluated.completeness >= 75 ? "completed" : state.bootstrapStatus,
        })).catch(() => undefined);
      }
      bot.updatedAt = this.now().toISOString();
      await atomicWriteFile(path.join(dir, "bot.json"), `${JSON.stringify(bot, null, 2)}\n`);
      return await this.readCoreFiles(id);
    });
  }

  /** 将用户传入的知识库相对路径解析并锁定在 <botHome>/knowledge 目录内，严防路径穿越。 */
  resolveKnowledgeFilePath(botId: string, rawRelativePath: string): { relativePath: string; absolutePath: string } {
    const id = assertValidBotId(botId);
    const normalizedInput = rawRelativePath.trim().replace(/\\/g, "/").replace(/^\/+/, "");
    if (!normalizedInput || normalizedInput.length > 240 || normalizedInput.includes("\0")) {
      throw new TaskBotValidationError("知识库文件路径不合法", "taskbot_invalid_knowledge_path", 400);
    }
    const segments = normalizedInput.split("/").filter(Boolean);
    if (segments.length === 0 || segments.length > TASKBOT_MAX_KNOWLEDGE_DEPTH) {
      throw new TaskBotValidationError(
        `知识库文件层级不能超过 ${TASKBOT_MAX_KNOWLEDGE_DEPTH} 层`,
        "taskbot_invalid_knowledge_path",
        400,
      );
    }
    for (const seg of segments) {
      if (seg === "." || seg === ".." || seg.startsWith(".")) {
        throw new TaskBotValidationError("知识库路径禁止包含隐藏目录或上级跳转", "taskbot_invalid_knowledge_path", 400);
      }
    }
    const ext = path.extname(segments[segments.length - 1]!).toLowerCase();
    if (!KNOWLEDGE_ALLOWED_EXTENSIONS.has(ext)) {
      throw new TaskBotValidationError(
        "知识库文档仅支持 .md、.markdown、.txt、.json、.yaml、.yml、.csv 格式",
        "taskbot_invalid_knowledge_extension",
        400,
      );
    }
    const relativePath = segments.join("/");
    const root = path.resolve(this.knowledgeDir(id));
    const absolutePath = path.resolve(root, relativePath);
    if (absolutePath !== root && !absolutePath.startsWith(`${root}${path.sep}`)) {
      throw new TaskBotValidationError("知识库文件路径越界", "taskbot_invalid_knowledge_path", 400);
    }
    return { relativePath, absolutePath };
  }

  async listKnowledgeFiles(botId: string): Promise<TaskBotKnowledgeFileMeta[]> {
    const id = assertValidBotId(botId);
    const root = this.knowledgeDir(id);
    const results: TaskBotKnowledgeFileMeta[] = [];

    const walk = async (currentDir: string, prefix: string, depth: number): Promise<void> => {
      if (depth > TASKBOT_MAX_KNOWLEDGE_DEPTH || results.length >= TASKBOT_MAX_KNOWLEDGE_FILES) return;
      const entries = await fs.readdir(currentDir, { withFileTypes: true }).catch(() => []);
      entries.sort((a, b) => a.name.localeCompare(b.name));
      for (const entry of entries) {
        if (results.length >= TASKBOT_MAX_KNOWLEDGE_FILES) break;
        if (entry.name.startsWith(".") || entry.isSymbolicLink()) continue;
        const full = path.join(currentDir, entry.name);
        const rel = prefix ? `${prefix}/${entry.name}` : entry.name;
        if (entry.isDirectory()) {
          await walk(full, rel, depth + 1);
        } else if (entry.isFile()) {
          const ext = path.extname(entry.name).toLowerCase();
          if (!KNOWLEDGE_ALLOWED_EXTENSIONS.has(ext)) continue;
          const stat = await fs.stat(full).catch(() => undefined);
          if (!stat) continue;
          const head = await readFileHead(full, 1024);
          results.push({
            path: rel,
            title: extractDocumentTitle(head, entry.name),
            sizeBytes: stat.size,
            updatedAt: stat.mtime.toISOString(),
          });
        }
      }
    };

    await walk(root, "", 1);
    return results;
  }

  async readKnowledgeFile(botId: string, relPath: string): Promise<{ path: string; content: string; sizeBytes: number }> {
    const id = assertValidBotId(botId);
    await this.requireBot(id);
    const { relativePath, absolutePath } = this.resolveKnowledgeFilePath(id, relPath);
    const stat = await fs.lstat(absolutePath).catch(() => undefined);
    if (!stat || stat.isSymbolicLink() || !stat.isFile()) {
      throw new TaskBotValidationError("找不到指定的知识库文档", "taskbot_knowledge_not_found", 404);
    }
    if (stat.size > TASKBOT_MAX_KNOWLEDGE_FILE_BYTES) {
      throw new TaskBotValidationError("知识库文档超过大小上限", "taskbot_knowledge_too_large", 413);
    }
    const content = await fs.readFile(absolutePath, "utf8");
    return { path: relativePath, content, sizeBytes: stat.size };
  }

  async writeKnowledgeFile(botId: string, relPath: string, content: string): Promise<TaskBotKnowledgeFileMeta> {
    const id = assertValidBotId(botId);
    return await this.serialized(`knowledge:${id}`, async () => {
      await this.requireBot(id);
      const { relativePath, absolutePath } = this.resolveKnowledgeFilePath(id, relPath);
      const bytes = Buffer.byteLength(content, "utf8");
      if (bytes > TASKBOT_MAX_KNOWLEDGE_FILE_BYTES) {
        throw new TaskBotValidationError(
          `单篇知识库文档不能超过 ${TASKBOT_MAX_KNOWLEDGE_FILE_BYTES / 1024} KiB`,
          "taskbot_knowledge_too_large",
          413,
        );
      }
      const existing = await this.listKnowledgeFiles(id);
      const existsAlready = existing.some((item) => item.path === relativePath);
      if (!existsAlready && existing.length >= TASKBOT_MAX_KNOWLEDGE_FILES) {
        throw new TaskBotValidationError(
          `单个智能体知识库最多包含 ${TASKBOT_MAX_KNOWLEDGE_FILES} 篇文档`,
          "taskbot_knowledge_limit_reached",
          409,
        );
      }
      await atomicWriteFile(absolutePath, content);
      const stat = await fs.stat(absolutePath);
      return {
        path: relativePath,
        title: extractDocumentTitle(content, path.basename(relativePath)),
        sizeBytes: stat.size,
        updatedAt: stat.mtime.toISOString(),
      };
    });
  }

  async deleteKnowledgeFile(botId: string, relPath: string): Promise<void> {
    const id = assertValidBotId(botId);
    await this.serialized(`knowledge:${id}`, async () => {
      await this.requireBot(id);
      const { absolutePath } = this.resolveKnowledgeFilePath(id, relPath);
      const stat = await fs.lstat(absolutePath).catch(() => undefined);
      if (!stat || stat.isSymbolicLink() || !stat.isFile()) {
        throw new TaskBotValidationError("找不到指定的知识库文档", "taskbot_knowledge_not_found", 404);
      }
      await fs.unlink(absolutePath);
    });
  }

  async readTaskIndex(botId: string): Promise<TaskBotTaskSummary[]> {
    const id = assertValidBotId(botId);
    const items = await readJsonFile<TaskBotTaskSummary[]>(path.join(this.tasksDir(id), "index.json"));
    return Array.isArray(items) ? items : [];
  }

  async listTasks(
    botId: string,
    query: { status?: TaskBotTaskStatus; limit?: number; offset?: number } = {},
  ): Promise<{ items: TaskBotTaskSummary[]; total: number; offset: number; limit: number }> {
    const id = assertValidBotId(botId);
    await this.requireBot(id);
    const all = await this.readTaskIndex(id);
    const filtered = query.status ? all.filter((item) => item.status === query.status) : all;
    const limit = Math.max(1, Math.min(100, Math.trunc(query.limit ?? 20) || 20));
    const offset = Math.max(0, Math.trunc(query.offset ?? 0) || 0);
    return {
      items: filtered.slice(offset, offset + limit),
      total: filtered.length,
      offset,
      limit,
    };
  }

  async findTaskByIdempotencyKey(botId: string, key: string): Promise<TaskBotTaskRecord | undefined> {
    const normalized = key.trim();
    if (!normalized) return undefined;
    const index = await this.readTaskIndex(botId);
    const hit = index.find((item) => item.idempotencyKey === normalized);
    if (!hit) return undefined;
    return await this.getTask(botId, hit.id);
  }

  // 分批轮转，防止前 200 项均为单聊附件时后续过期文件永远得不到清理。
  private readonly cleanupOffsets = new Map<string, number>();

  async cleanupExpiredHookAttachments(botId: string, nowMs = Date.now()): Promise<number> {
    const { id } = await this.requireBot(botId);
    const dir = this.chatAttachmentsDir(id);
    const entries = await fs.opendir(dir).catch(error => {
      if (error.code !== "ENOENT") throw error;
    });
    if (!entries) return 0;
    const offset = this.cleanupOffsets.get(id) ?? 0;
    let seen = 0;
    const expired: SessionAttachment[] = [];
    for await (const entry of entries) {
      if (!entry.isFile() || !/^att_[a-f0-9]{16,64}\.meta\.json$/.test(entry.name)) continue;
      if (++seen <= offset) continue;
      const image = await readTaskBotAttachmentMeta(dir, id, entry.name.slice(0, -10), { at: nowMs, expired: true });
      if (image) expired.push(image);
      if (seen - offset >= 200) break;
    }
    this.cleanupOffsets.delete(id);
    if (seen - offset >= 200) {
      if (this.cleanupOffsets.size >= 1024) this.cleanupOffsets.delete(this.cleanupOffsets.keys().next().value!);
      this.cleanupOffsets.set(id, seen);
    }
    if (!expired.length) return 0;
    return this.serialized(`tasks:${id}`, async () => {
      const active = new Set<string>();
      for (const item of await this.readTaskIndex(id)) {
        if (isTerminalTaskStatus(item.status)) continue;
        const task = await this.getTask(id, item.id);
        if (!task) return 0;
        for (const image of task.attachments ?? []) active.add(image.id);
      }
      let removed = 0;
      for (const image of expired) {
        if (active.has(image.id)) continue;
        const meta = path.resolve(dir, image.id + ".meta.json");
        ensurePathInside(dir, meta);
        await fs.rm(image.absolutePath, { force: true });
        await fs.rm(meta, { force: true });
        removed++;
      }
      if (this.cleanupOffsets.get(id) === seen) this.cleanupOffsets.set(id, seen - removed);
      return removed;
    });
  }

  async createTask(
    botId: string,
    record: Omit<TaskBotTaskRecord, "id" | "botId" | "createdAt" | "updatedAt">,
    inputMarkdown: string,
    attachmentIds: string[] = [],
  ): Promise<TaskBotTaskRecord> {
    const id = assertValidBotId(botId);
    return await this.serialized(`tasks:${id}`, async () => {
      await this.requireBot(id);
      // 和清理共用任务写队列，保证校验到索引提交之间不会被清理。
      const attachments = [];
      const now = this.now().getTime();
      for (const attachmentId of attachmentIds) {
        const image = await readTaskBotAttachmentMeta(this.chatAttachmentsDir(id), id, attachmentId, { at: now, expired: false });
        if (!image || !await fs.lstat(image.absolutePath).then(stat => stat.isFile(), () => false)
          || !await fs.access(image.absolutePath, fs.constants.R_OK).then(() => true, () => false)) {
          throw new TaskBotValidationError("图片不存在或已失效", "taskbot_attachment_not_found", 400);
        }
        attachments.push(image);
      }
      const taskId = `tb_${this.now().getTime().toString(36)}_${randomUUID().slice(0, 6)}`;
      const nowIso = this.now().toISOString();
      const full: TaskBotTaskRecord = {
        ...record,
        ...(attachments.length ? { attachments } : {}),
        id: taskId,
        botId: id,
        createdAt: nowIso,
        updatedAt: nowIso,
      };
      const dir = this.taskDir(id, taskId);
      await fs.mkdir(dir, { recursive: true });
      await Promise.all([
        atomicWriteFile(path.join(dir, "task.json"), `${JSON.stringify(full, null, 2)}\n`),
        atomicWriteFile(path.join(dir, "input.md"), inputMarkdown),
      ]);
      const index = await this.readTaskIndex(id);
      index.unshift(summarizeTask(full));
      await atomicWriteFile(path.join(this.tasksDir(id), "index.json"), `${JSON.stringify(index, null, 2)}\n`);
      return full;
    });
  }

  async getTask(botId: string, taskId: string): Promise<TaskBotTaskRecord | undefined> {
    const id = assertValidBotId(botId);
    const tid = assertValidTaskId(taskId);
    return await readJsonFile<TaskBotTaskRecord>(path.join(this.taskDir(id, tid), "task.json"));
  }

  async getTaskDetail(botId: string, taskId: string): Promise<TaskBotTaskDetail | undefined> {
    const task = await this.getTask(botId, taskId);
    if (!task) return undefined;
    const dir = this.taskDir(task.botId, task.id);
    const [inputMarkdown, planMarkdown, resultMarkdown, hookDeliveries] = await Promise.all([
      readTextOrEmpty(path.join(dir, "input.md")),
      readTextOrEmpty(path.join(dir, "plan.md")),
      readTextOrEmpty(path.join(dir, "result.md")),
      this.readHookDeliveries(task.botId, task.id),
    ]);
    return {
      ...task,
      inputMarkdown,
      ...(planMarkdown ? { planMarkdown } : {}),
      ...(resultMarkdown ? { resultMarkdown } : {}),
      hookDeliveries,
    };
  }

  async updateTask(
    botId: string,
    taskId: string,
    updater: (current: TaskBotTaskRecord) => TaskBotTaskRecord,
  ): Promise<TaskBotTaskRecord> {
    const id = assertValidBotId(botId);
    const tid = assertValidTaskId(taskId);
    return await this.serialized(`tasks:${id}`, async () => {
      const current = await this.getTask(id, tid);
      if (!current) {
        throw new TaskBotValidationError("找不到指定的任务单", "taskbot_task_not_found", 404);
      }
      const next: TaskBotTaskRecord = {
        ...updater(current),
        id: current.id,
        botId: current.botId,
        createdAt: current.createdAt,
        updatedAt: this.now().toISOString(),
      };
      await atomicWriteFile(path.join(this.taskDir(id, tid), "task.json"), `${JSON.stringify(next, null, 2)}\n`);
      const index = await this.readTaskIndex(id);
      const summary = summarizeTask(next);
      const existingIdx = index.findIndex((item) => item.id === tid);
      if (existingIdx >= 0) index[existingIdx] = summary;
      else index.unshift(summary);
      await atomicWriteFile(path.join(this.tasksDir(id), "index.json"), `${JSON.stringify(index, null, 2)}\n`);
      this.notifyChange({ botId: id, updatedAt: next.updatedAt, reason: "task" });
      return next;
    });
  }

  async writeTaskArtifact(botId: string, taskId: string, kind: "plan" | "result", content: string): Promise<void> {
    const dir = this.taskDir(botId, taskId);
    await atomicWriteFile(path.join(dir, `${kind}.md`), content);
  }

  async appendHookDelivery(botId: string, taskId: string, record: TaskBotWebhookDeliveryRecord): Promise<void> {
    const id = assertValidBotId(botId);
    const tid = assertValidTaskId(taskId);
    await this.serialized(`hooks:${id}:${tid}`, async () => {
      const filePath = path.join(this.taskDir(id, tid), "hooks.jsonl");
      const existing = await this.readHookDeliveries(id, tid);
      const trimmed = [...existing, record].slice(-TASKBOT_MAX_HOOK_LOG_ENTRIES);
      const lines = trimmed.map((item) => JSON.stringify(item)).join("\n");
      await atomicWriteFile(filePath, lines ? `${lines}\n` : "");
    });
  }

  async readHookDeliveries(botId: string, taskId: string): Promise<TaskBotWebhookDeliveryRecord[]> {
    const raw = await readTextOrEmpty(path.join(this.taskDir(botId, taskId), "hooks.jsonl"));
    if (!raw.trim()) return [];
    const results: TaskBotWebhookDeliveryRecord[] = [];
    for (const line of raw.split(/\r?\n/)) {
      const trimmed = line.trim();
      if (!trimmed) continue;
      try {
        results.push(JSON.parse(trimmed) as TaskBotWebhookDeliveryRecord);
      } catch {
        // 忽略损坏单行，确保其余日志仍可读。
      }
    }
    return results;
  }

  chatDir(botId: string): string {
    return path.join(this.botDir(botId), "chat");
  }

  chatAttachmentsDir(botId: string): string {
    const id = assertValidBotId(botId);
    const managedRoot = this.managedDataRootByBotId.get(id);
    return managedRoot
      ? path.join(managedRoot, "taskbots", id, "attachments")
      : path.join(this.chatDir(id), "attachments");
  }

  chatThreadFile(botId: string, threadId: string): string {
    return path.join(this.chatDir(botId), `${assertValidThreadId(threadId)}.json`);
  }

  /** 每个小助手严格只保留唯一主会话：若历史存在旧线程则复用最新一条，否则创建固定 primary 线程。 */
  async getOrCreatePrimaryChatThread(botId: string): Promise<TaskBotChatThreadDetail> {
    const id = assertValidBotId(botId);
    return await this.serialized(`chat:${id}`, async () => {
      const bot = await this.requireBot(id);
      const existingPrimary = await this.getChatThread(id,"primary");
      if (existingPrimary) {
        return existingPrimary;
      }
      const index = await readJsonFile<TaskBotChatThreadSummary[]>(path.join(this.chatDir(id), "index.json"));
      if (Array.isArray(index) && index.length > 0) {
        for (const item of index) {
          if (!item?.id) continue;
          const legacy = await this.getChatThread(id,item.id);
          if (legacy) {
            return legacy;
          }
        }
      }
      const nowIso = this.now().toISOString();
      const thread: TaskBotChatThreadDetail = {
        id: "primary",
        botId: id,
        title: bot.name,
        status: "idle",
        messageCount: 0,
        provider: bot.provider,
        ...(bot.providerConfigId ? { providerConfigId: bot.providerConfigId } : {}),
        ...(bot.model ? { model: bot.model } : {}),
        messages: [],
        createdAt: nowIso,
        updatedAt: nowIso,
      };
      await atomicWriteFile(this.chatThreadFile(id, thread.id), `${JSON.stringify(thread, null, 2)}\n`);
      await atomicWriteFile(
        path.join(this.chatDir(id), "index.json"),
        `${JSON.stringify([summarizeChatThread(thread)], null, 2)}\n`,
      );
      return thread;
    });
  }

  async clearPrimaryChatThread(botId: string): Promise<TaskBotChatThreadDetail> {
    const primary = await this.getOrCreatePrimaryChatThread(botId);
    const bot = await this.requireBot(botId);
    const cleared = await this.updateChatThread(bot.id, primary.id, (current) => ({
      ...current,
      title: bot.name,
      status: "idle",
      sessionId: undefined,
      contextEpoch: (current.contextEpoch ?? 0) + 1,
      contextResetBeforeMessageId: undefined,
      pendingApproval: undefined,
      pendingInput: undefined,
      errorMessage: undefined,
      messages: [],
    }));
    // 共享目录中的 Hook 图片由任务生命周期管理，清空聊天只清除已提交的单聊附件。
    const dir = this.chatAttachmentsDir(bot.id);
    const entries = await fs.opendir(dir).catch(error => {
      if (error.code !== "ENOENT") throw error;
    });
    if (entries) {
      for await (const entry of entries) {
        if (!entry.isFile() || !/^att_[a-f0-9]{16,64}\.meta\.json$/.test(entry.name)) continue;
        const meta = path.resolve(dir, entry.name);
        ensurePathInside(dir, meta);
        const record = await readJsonFile<{ source?: string; botId: string; attachment: SessionAttachment }>(meta);
        if (!record || record.source || record.botId !== bot.id || record.attachment?.id + ".meta.json" !== entry.name) continue;
        for (const file of [record.attachment.absolutePath, record.attachment.extractedTextAbsolutePath, meta]) {
          if (!file || (file !== meta && !path.basename(file).startsWith(record.attachment.id + "-"))) continue;
          ensurePathInside(dir, file);
          await fs.rm(file, { force: true });
        }
      }
      await fs.rmdir(dir).catch(error => {
        if (error.code !== "ENOTEMPTY" && error.code !== "ENOENT") throw error;
      });
    }
    return cleared;
  }

  async listChatThreads(botId: string): Promise<TaskBotChatThreadSummary[]> {
    const id = assertValidBotId(botId);
    await this.requireBot(id);
    const items = await readJsonFile<TaskBotChatThreadSummary[]>(path.join(this.chatDir(id), "index.json"));
    if (!Array.isArray(items) || items.length === 0) return [];
    // 单小助手唯一会话策略：对外始终只暴露主会话一条。
    const primary = items.find((item) => item?.id === "primary") ?? items[0];
    return primary ? [primary] : [];
  }

  async createChatThread(
    botId: string,
    _input: { title?: string } = {},
  ): Promise<TaskBotChatThreadDetail> {
    // 禁止单个小助手产生多个会话，统一复用唯一主会话。
    return await this.getOrCreatePrimaryChatThread(botId);
  }

  async getChatThread(botId: string, threadId: string): Promise<TaskBotChatThreadDetail | undefined> {
    const id = assertValidBotId(botId);
    const tid = assertValidThreadId(threadId);
    const thread = await readJsonFile<StoredThread>(this.chatThreadFile(id, tid));
    // 内部凭据不得随线程详情、索引或 SSE 返回。
    if (thread) delete thread.callbackProtection;
    return thread;
  }

  async updateChatThread(
    botId: string,
    threadId: string,
    updater: (current: TaskBotChatThreadDetail) => TaskBotChatThreadDetail,
    protect?: (entries: ProtectedCallback[])=>void,
  ): Promise<TaskBotChatThreadDetail> {
    const id = assertValidBotId(botId);
    const tid = assertValidThreadId(threadId);
    return await this.serialized(`chat:${id}`, async () => {
      const current = await readJsonFile<StoredThread>(this.chatThreadFile(id,tid));
      if (!current) {
        throw new TaskBotValidationError("找不到指定的对话线程", "taskbot_chat_not_found", 404);
      }
      const entries = current.callbackProtection ?? [];
      delete current.callbackProtection;
      if (!Array.isArray(entries) || entries.length>200 || entries.some(e=>!e.key || !e.epoch))
        throw new TaskBotValidationError("回执保护记录损坏","taskbot_callback_invalid",409);
      protect?.(entries);
      if (entries.length>200) throw new TaskBotValidationError("待确认回执已满","taskbot_callback_full",503);
      const nextRaw = updater(current);
      // 单线程消息上限 200 条，防止单文件无限膨胀。
      const messages = nextRaw.messages.slice(-200);
      const resetBoundaryStillInWindow = Boolean(
        nextRaw.contextResetBeforeMessageId
        && messages.some((m) => m.id === nextRaw.contextResetBeforeMessageId),
      );
      const last = messages[messages.length - 1];
      const lastMessagePreview = formatChatMessagePreview(last);
      const next: TaskBotChatThreadDetail = {
        ...nextRaw,
        id: current.id,
        botId: current.botId,
        createdAt: current.createdAt,
        messages,
        messageCount: messages.length,
        lastMessagePreview,
        lastMessageRole: last?.role,
        lastMessageAt: last?.createdAt || undefined,
        updatedAt: this.now().toISOString(),
      };
      if (next.agySessionUsage && next.agySessionUsage.sessionId !== next.sessionId) {
        delete next.agySessionUsage;
      }
      if (next.contextResetBeforeMessageId && nextRaw.messages.length > 200 && !resetBoundaryStillInWindow) {
        delete next.contextResetBeforeMessageId;
      }
      await atomicWriteFile(this.chatThreadFile(id, tid), `${JSON.stringify(entries.length ? {...next,callbackProtection:entries} : next, null, 2)}\n`);
      await atomicWriteFile(
        path.join(this.chatDir(id), "index.json"),
        `${JSON.stringify([summarizeChatThread(next)], null, 2)}\n`,
      );
      this.chatMetaBackfillCache.delete(id);
      this.notifyChange({ botId: id, updatedAt: next.updatedAt, reason: "chat" });
      return next;
    });
  }

  async updateChatMessageDeliverables(
    botId: string,
    threadId: string,
    messageId: string,
    deliverables: NonNullable<TaskBotChatThreadDetail["messages"][number]["deliverables"]>,
    truncated = false,
  ): Promise<boolean> {
    if (!messageId.trim() || deliverables.length === 0) return false;
    let changed = false;
    await this.updateChatThread(botId, threadId, (current) => {
      const idx = current.messages.findIndex((m) => m.id === messageId);
      if (idx < 0) return current;
      changed = true;
      const nextMessages = [...current.messages];
      nextMessages[idx] = {
        ...nextMessages[idx]!,
        deliverables,
        ...(truncated ? { deliverablesTruncated: true } : { deliverablesTruncated: undefined }),
      };
      return { ...current, messages: nextMessages };
    });
    return changed;
  }

  async deleteChatThread(botId: string, threadId: string): Promise<void> {
    const id = assertValidBotId(botId);
    const tid = assertValidThreadId(threadId);
    await this.serialized(`chat:${id}`, async () => {
      await this.requireBot(id);
      await fs.unlink(this.chatThreadFile(id, tid)).catch(() => undefined);
      const index = await this.listChatThreads(id);
      const filtered = index.filter((item) => item.id !== tid);
      await atomicWriteFile(path.join(this.chatDir(id), "index.json"), `${JSON.stringify(filtered, null, 2)}\n`);
      this.chatMetaBackfillCache.delete(id);
    });
  }

  /** Gateway 重启时回收所有处于运行态的孤儿任务与对话，避免状态卡死。 */
  async recoverInterruptedTasks(): Promise<number> {
    const bots = await this.listBots();
    let recovered = 0;
    for (const bot of bots) {
      const index = await this.readTaskIndex(bot.id);
      for (const item of index) {
        if (isActiveTaskStatus(item.status)) {
          await this.updateTask(bot.id, item.id, (current) => ({
            ...current,
            status: "failed",
            errorCode: "gateway_restarted",
            errorMessage: "Gateway 重启导致任务中断，请重新发起或确认后重试。",
            pendingApproval: undefined,
            pendingInput: undefined,
            completedAt: this.now().toISOString(),
          }));
          recovered += 1;
        } else if (item.pendingInput) {
          await this.updateTask(bot.id, item.id, (current) => ({
            ...current,
            pendingInput: undefined,
          }));
        }
      }
      const threads = await this.listChatThreads(bot.id);
      for (const thread of threads) {
        const isActiveThread = thread.status === "running"
          || thread.status === "waiting_approval"
          || thread.status === "waiting_input";
        if (!isActiveThread && !thread.pendingApproval && !thread.pendingInput) continue;
        await this.updateChatThread(bot.id, thread.id, (current) => ({
          ...current,
          ...(isActiveThread ? { status: "idle" as const } : {}),
          pendingApproval: undefined,
          pendingInput: undefined,
        }));
      }
    }
    return recovered;
  }

  private assertCoreFileSizes(
    identity: string,
    soul: string,
    memory: string,
    heartbeat = "",
  ): void {
    if (Buffer.byteLength(identity, "utf8") > TASKBOT_MAX_IDENTITY_BYTES) {
      throw new TaskBotValidationError(
        `IDENTITY.md 大小不能超过 ${TASKBOT_MAX_IDENTITY_BYTES / 1024} KiB`,
        "taskbot_identity_too_large",
        413,
      );
    }
    if (Buffer.byteLength(soul, "utf8") > TASKBOT_MAX_SOUL_BYTES) {
      throw new TaskBotValidationError(
        `SOUL.md 大小不能超过 ${TASKBOT_MAX_SOUL_BYTES / 1024} KiB`,
        "taskbot_soul_too_large",
        413,
      );
    }
    if (Buffer.byteLength(memory, "utf8") > TASKBOT_MAX_MEMORY_BYTES) {
      throw new TaskBotValidationError(
        `MEMORY.md 大小不能超过 ${TASKBOT_MAX_MEMORY_BYTES / 1024} KiB`,
        "taskbot_memory_too_large",
        413,
      );
    }
    if (Buffer.byteLength(heartbeat, "utf8") > TASKBOT_MAX_HEARTBEAT_BYTES) {
      throw new TaskBotValidationError(
        `HEARTBEAT.md 大小不能超过 ${TASKBOT_MAX_HEARTBEAT_BYTES / 1024} KiB`,
        "taskbot_heartbeat_too_large",
        413,
      );
    }
  }

  private async allocateUniqueBotId(name: string): Promise<string> {
    const base = slugifyBotId(name);
    if (!(await this.getBot(base))) return base;
    for (let i = 2; i <= 99; i += 1) {
      const candidate = `${base.slice(0, 56)}-${i}`;
      if (!(await this.getBot(candidate))) return candidate;
    }
    return `bot-${randomBytes(4).toString("hex")}`;
  }
}

function summarizeSingleLineText(raw: string | undefined, maxChars = 100): string | undefined {
  const cleaned = String(raw ?? "")
    .replace(/```[\s\S]*?```/g, " [代码] ")
    .replace(/!\[([^\]]*)\]\([^)]*\)/g, (_m, alt: string) => (alt && alt.trim() ? alt.trim() : "[图片]"))
    .replace(/\[([^\]]+)\]\([^)]*\)/g, "$1")
    .replace(/`([^`]+)`/g, "$1")
    .replace(/^[#>\-*+\s]+/gm, "")
    .replace(/[*_~]+/g, "")
    .replace(/\s+/g, " ")
    .trim();
  if (!cleaned) return undefined;
  const chars = [...cleaned];
  return chars.length > maxChars ? `${chars.slice(0, maxChars).join("")}…` : cleaned;
}

function privateChatTime(value?: string): number {
  const ms = value ? Date.parse(value) : NaN;
  return ms > 0 ? ms : 0;
}

/** 与前端侧栏统一：仅取私聊、非群聊直连活跃与巡检时间中的最新值（排除协作群活动）；缺失创建时间的旧数据兜底 updatedAt。 */
function taskBotActivityTime(
  bot: Pick<
    TaskBotPublicView,
    "lastMessageAt" | "lastActiveAt" | "heartbeatState" | "createdAt" | "updatedAt"
  >,
): number {
  const latest = Math.max(
    privateChatTime(bot.lastMessageAt),
    privateChatTime(bot.lastActiveAt),
    privateChatTime(bot.heartbeatState?.lastRunAt),
  );
  if (latest > 0) return latest;
  return privateChatTime(bot.createdAt) ? 0 : privateChatTime(bot.updatedAt);
}

function formatChatMessagePreview(
  msg: Pick<TaskBotChatMessage, "content" | "attachments"> | undefined,
): string | undefined {
  if (!msg) return undefined;
  const text = summarizeSingleLineText(msg.content, 100);
  if (text) return text;
  if (Array.isArray(msg.attachments) && msg.attachments.length > 0) {
    const hasImage = msg.attachments.some(
      (att) =>
        att.kind === "image"
        || String(att.mimeType ?? "").toLowerCase().startsWith("image/")
        || /\.(png|jpe?g|gif|webp|bmp|svg)$/i.test(att.originalName ?? ""),
    );
    return hasImage ? "[图片]" : "[文件]";
  }
  return undefined;
}

function resolveStoreActiveSummary(
  primarySummary: TaskBotChatThreadSummary | undefined,
  firstActiveTask: TaskBotTaskSummary | undefined,
  heartbeatState: TaskBotHeartbeatState | undefined,
): string | undefined {
  if (primarySummary?.status === "running") {
    return "正在思考与回复…";
  }
  if (primarySummary?.status === "waiting_approval") {
    return summarizeSingleLineText(primarySummary.pendingApproval?.summary) ?? "等待权限审批…";
  }
  if (primarySummary?.status === "waiting_input") {
    return summarizeSingleLineText(primarySummary.pendingInput?.summary) ?? "等待你回答问题…";
  }
  if (heartbeatState?.running) {
    return "正在执行主动巡检…";
  }
  if (!firstActiveTask) return undefined;
  if (firstActiveTask.status === "waiting_approval") {
    return (
      summarizeSingleLineText(firstActiveTask.pendingApproval?.summary)
      ?? summarizeSingleLineText(`等待审批：${firstActiveTask.title}`)
      ?? "等待权限审批…"
    );
  }
  if (firstActiveTask.status === "waiting_input") {
    return (
      summarizeSingleLineText(firstActiveTask.pendingInput?.summary)
      ?? summarizeSingleLineText(`等待回答：${firstActiveTask.title}`)
      ?? "等待你回答问题…"
    );
  }
  const title = summarizeSingleLineText(firstActiveTask.title, 84);
  if (firstActiveTask.status === "queued" || firstActiveTask.status === "queued_execute") {
    return title ? `排队中：${title}` : "排队等待执行…";
  }
  if (firstActiveTask.status === "analyzing") {
    return title ? `分析中：${title}` : "正在分析需求与代码…";
  }
  return title ? `执行中：${title}` : "正在执行任务…";
}

async function mapWithConcurrency<T, R>(
  items: readonly T[],
  limit: number,
  worker: (item: T) => Promise<R>,
): Promise<R[]> {
  if (items.length === 0) return [];
  const results = new Array<R>(items.length);
  const workerCount = Math.max(1, Math.min(Math.floor(limit) || 1, items.length));
  let cursor = 0;
  const runWorker = async (): Promise<void> => {
    while (cursor < items.length) {
      const idx = cursor;
      cursor += 1;
      results[idx] = await worker(items[idx]!);
    }
  };
  await Promise.all(Array.from({ length: workerCount }, () => runWorker()));
  return results;
}

function summarizeChatThread(thread: TaskBotChatThreadDetail): TaskBotChatThreadSummary {
  return {
    id: thread.id,
    botId: thread.botId,
    title: thread.title,
    status: thread.status,
    ...(thread.sessionId ? { sessionId: thread.sessionId } : {}),
    ...(thread.boundProjectId !== undefined ? { boundProjectId: thread.boundProjectId } : {}),
    ...(thread.boundLocalFolderId ? { boundLocalFolderId: thread.boundLocalFolderId } : {}),
    ...(thread.effectiveMemoryProject ? { effectiveMemoryProject: thread.effectiveMemoryProject } : {}),
    ...(thread.contextEpoch !== undefined ? { contextEpoch: thread.contextEpoch } : {}),
    ...(thread.contextResetBeforeMessageId
      ? { contextResetBeforeMessageId: thread.contextResetBeforeMessageId }
      : {}),
    messageCount: thread.messageCount,
    ...(thread.lastMessagePreview ? { lastMessagePreview: thread.lastMessagePreview } : {}),
    ...(thread.lastMessageRole ? { lastMessageRole: thread.lastMessageRole } : {}),
    ...(thread.lastMessageAt ? { lastMessageAt: thread.lastMessageAt } : {}),
    ...(thread.pendingApproval ? { pendingApproval: thread.pendingApproval } : {}),
    ...(thread.pendingInput ? { pendingInput: thread.pendingInput } : {}),
    createdAt: thread.createdAt,
    updatedAt: thread.updatedAt,
  };
}

async function readFileHead(filePath: string, maxBytes: number): Promise<string> {
  const handle = await fs.open(filePath, "r");
  try {
    const buffer = Buffer.alloc(maxBytes);
    const { bytesRead } = await handle.read(buffer, 0, maxBytes, 0);
    return buffer.subarray(0, bytesRead).toString("utf8");
  } finally {
    await handle.close();
  }
}
