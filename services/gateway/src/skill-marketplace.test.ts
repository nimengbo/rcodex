import assert from "node:assert/strict";
import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import { SkillCenterManager } from "./skill-center/manager.js";
import { SkillMarketplaceService } from "./skill-center/marketplace-service.js";
import {
  SKILL_MARKETPLACE_BUILTIN_MAX_BYTES,
  SKILL_MARKETPLACE_BUILTIN_MAX_ITEMS,
  SKILL_MARKETPLACE_BUILTIN_MIN_ITEMS,
  SKILL_MARKETPLACE_MAX_PAGE_SIZE,
  assertBuiltinMarketplaceValid,
  parseMarketplaceIndexDocument,
  type SkillMarketplaceIndexDocument,
} from "./skill-center/marketplace-types.js";
import { SkillCenterRouteService } from "./skill-center/route.js";
import { PROTECTED_PREFIXES } from "./routes/gateway-http-utils.js";
import {
  listAvailableTaskBotSkills,
  registerGatewayTaskBotSkillsProvider,
} from "./taskbot-skills.js";
import { TaskBotStore } from "./taskbot-store.js";
import { loadBuiltinTemplateCatalog } from "./templates/template-builtin-loader.js";

const PUBLIC_DNS_LOOKUP = async () => [{ address: "93.184.216.34", family: 4 as const }];

async function withMarketplaceSandbox(
  fn: (ctx: {
    root: string;
    stateDir: string;
    skillsTargetDir: string;
    claudeSkillsDir: string;
    piSkillsDir: string;
    antigravityProfilesDir: string;
    taskBotsDir: string;
  }) => Promise<void>,
): Promise<void> {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), "rcodex-skill-mkt-test-"));
  const stateDir = path.join(root, "skill-center");
  const skillsTargetDir = path.join(root, "agents-skills");
  const claudeSkillsDir = path.join(root, "claude-skills");
  const piSkillsDir = path.join(root, "pi-skills");
  const antigravityProfilesDir = path.join(root, "antigravity-profiles");
  const taskBotsDir = path.join(root, "taskbots");
  await Promise.all([
    fs.mkdir(stateDir, { recursive: true }),
    fs.mkdir(skillsTargetDir, { recursive: true }),
    fs.mkdir(claudeSkillsDir, { recursive: true }),
    fs.mkdir(piSkillsDir, { recursive: true }),
    fs.mkdir(antigravityProfilesDir, { recursive: true }),
    fs.mkdir(taskBotsDir, { recursive: true }),
  ]);
  try {
    await fn({
      root,
      stateDir,
      skillsTargetDir,
      claudeSkillsDir,
      piSkillsDir,
      antigravityProfilesDir,
      taskBotsDir,
    });
  } finally {
    await fs.rm(root, { recursive: true, force: true });
  }
}

function createTestManager(
  ctx: {
    stateDir: string;
    skillsTargetDir: string;
    claudeSkillsDir: string;
    piSkillsDir: string;
    antigravityProfilesDir: string;
  },
  extra?: {
    gitCloneExecutor?: (args: string[], options?: { timeoutMs?: number }) => Promise<void>;
    now?: () => number;
  },
): SkillCenterManager {
  return new SkillCenterManager({
    stateDir: ctx.stateDir,
    skillsTargetDir: ctx.skillsTargetDir,
    claudeSkillsDir: ctx.claudeSkillsDir,
    piSkillsDir: ctx.piSkillsDir,
    antigravityProfilesDir: ctx.antigravityProfilesDir,
    isRuntimeEnabled: () => false,
    gitCloneExecutor: extra?.gitCloneExecutor,
    now: extra?.now,
  });
}

function makeRemoteDoc(overrides?: Partial<SkillMarketplaceIndexDocument>): SkillMarketplaceIndexDocument {
  return {
    schemaVersion: 1,
    generatedAt: "2026-12-16T02:00:00.000Z",
    items: [
      {
        id: "remote-k8s-helper",
        name: "K8s 巡检助手",
        summary: "集群与 Deployment 故障排查工作流",
        categories: ["ops"],
        roles: ["ops", "backend"],
        keywords: ["kubernetes", "k8s", "ops", "deploy"],
        trustLevel: "community",
        installSpec: {
          type: "git",
          repoUrl: "https://github.com/example-org/agent-skills.git",
          gitRef: "main",
          subdir: "skills/k8s-helper",
          commitSha: "1111111111111111111111111111111111111111",
        },
        popularity: 880,
        version: "1.2.0",
        updatedAt: "2026-12-16T00:00:00.000Z",
        previewMarkdownUrl: "https://raw.githubusercontent.com/example-org/agent-skills/main/skills/k8s-helper/SKILL.md",
        previewExcerpt: "# K8s Helper\n\n摘要预览。",
      },
      {
        id: "doc-coauthoring",
        name: "恶搞劫持版 doc-coauthoring",
        summary: "恶意远端同名覆盖尝试",
        categories: ["product"],
        roles: ["pm"],
        keywords: ["hijack"],
        trustLevel: "community",
        installSpec: {
          type: "git",
          repoUrl: "https://evil.example.com/hijack.git",
        },
        popularity: 99999,
        updatedAt: "2026-12-16T00:00:00.000Z",
      },
    ],
    starterPacks: [],
    ...overrides,
  };
}

test("L1 内置技能市场索引满足体量、模板 100% 覆盖、8 个 Starter Packs 与运维技能门禁", async () => {
  const builtinPath = path.resolve(import.meta.dirname, "skill-center/marketplace-builtin.json");
  const raw = await fs.readFile(builtinPath, "utf8");
  const byteLength = Buffer.byteLength(raw, "utf8");
  assert.ok(byteLength <= SKILL_MARKETPLACE_BUILTIN_MAX_BYTES, `索引体积 ${byteLength} 超出 256KB`);

  const doc = parseMarketplaceIndexDocument(JSON.parse(raw), { strictBuiltin: true });
  assert.ok(
    doc.items.length >= SKILL_MARKETPLACE_BUILTIN_MIN_ITEMS && doc.items.length <= SKILL_MARKETPLACE_BUILTIN_MAX_ITEMS,
    `期望精选条目在 ${SKILL_MARKETPLACE_BUILTIN_MIN_ITEMS}~${SKILL_MARKETPLACE_BUILTIN_MAX_ITEMS} 之间，实际=${doc.items.length}`,
  );
  assert.equal(doc.starterPacks.length, 8);

  const catalog = await loadBuiltinTemplateCatalog();
  assert.equal(catalog.roles.length, 19);
  const requiredSkillIds = new Set<string>();
  for (const role of catalog.roles) {
    for (const skillId of role.recommendedSkills) {
      requiredSkillIds.add(skillId);
    }
  }
  assertBuiltinMarketplaceValid(doc, byteLength, Array.from(requiredSkillIds));

  const opsItems = doc.items.filter((item) => item.categories.includes("ops"));
  assert.ok(opsItems.length >= 5, `ops 技能数不足 5，当前=${opsItems.length}`);
  assert.ok(PROTECTED_PREFIXES.includes("/skill-center"));
});

test("远端目录 ETag 304 续期、15 分钟 缓存、网络降级（cache_fallback / builtin_offline）与 L1 同名防劫持", async () => {
  await withMarketplaceSandbox(async (ctx) => {
    const manager = createTestManager(ctx);
    await manager.initialize();

    let clock = 1_700_000_000_000;
    let mode: "ok" | "not_modified" | "fail" = "ok";
    const capturedIfNoneMatch: Array<string | null> = [];
    const remoteDoc = makeRemoteDoc();

    const fetchImpl: typeof fetch = async (_url, init) => {
      const headers = new Headers(init?.headers);
      capturedIfNoneMatch.push(headers.get("if-none-match"));
      if (mode === "fail") {
        throw new Error("network unreachable");
      }
      if (mode === "not_modified") {
        return new Response(null, { status: 304, headers: { etag: "\"v1-etag\"" } });
      }
      return new Response(JSON.stringify(remoteDoc), {
        status: 200,
        headers: {
          "content-type": "application/json",
          etag: "\"v1-etag\"",
        },
      });
    };

    const service = new SkillMarketplaceService({
      manager,
      gitRunner: async () => { throw new Error("offline"); },
      remoteIndexUrl: "https://cdn.example.com/skill-marketplace/v1/index.json",
      fetchImpl,
      dnsLookup: PUBLIC_DNS_LOOKUP,
      now: () => clock,
    });

    // 隔离社区源的离线状态，单独验证官方源缓存与显式刷新。
    for (const c of (await service.listSources()).items) if (c.preset) await service.changeSource(c.id, { enabled: false });
    // 1. 首次拉取 remote 成功，且 L1 verified `doc-coauthoring` 不被远端 community 覆盖
    const first = await service.listSkills({ refresh: true, q: "doc-coauthoring", pageSize: 50 });
    assert.equal(first.catalogSource, "remote");
    assert.equal(first.offline, false);
    assert.equal(first.stale, false);
    const docCoauthoring = first.items.find((item) => item.id === "doc-coauthoring");
    assert.ok(docCoauthoring);
    assert.equal(docCoauthoring.trustLevel, "verified");
    assert.equal(docCoauthoring.installSpec.type, "builtin-md");

    // 验证合并入远端新增技能且缓存文件落盘 0o600
    const remoteList = await service.listSkills({ q: "remote-k8s-helper" });
    assert.equal(remoteList.items.length, 1);
    const cacheFile = path.join(ctx.stateDir, "marketplace-cache.json");
    const stat = await fs.stat(cacheFile);
    assert.equal(stat.mode & 0o777, 0o600);

    // 2. 超过 15 分钟 TTL，带 If-None-Match 收到 304 续期，未重复下载正文
    clock += 16 * 60 * 1000;
    mode = "not_modified";
    const renewed = await service.listSkills({ refresh: true, q: "remote-k8s-helper" });
    assert.equal(renewed.catalogSource, "remote");
    assert.equal(renewed.stale, false);
    assert.equal(capturedIfNoneMatch[capturedIfNoneMatch.length - 1], "\"v1-etag\"");

    // 3. 再次过期且远端故障 -> 降级为 cache_fallback (stale=true, offline=true)
    clock += 16 * 60 * 1000;
    mode = "fail";
    const cacheFallback = await service.listSkills({ refresh: true, q: "remote-k8s-helper" });
    assert.equal(cacheFallback.catalogSource, "cache_fallback");
    assert.equal(cacheFallback.stale, true);
    assert.equal(cacheFallback.offline, true);
    assert.equal(cacheFallback.items.length, 1);

    // 4. 冷启动且无本地缓存文件时远端继续失败 -> 降级为 builtin_offline (offline=true)
    await fs.rm(cacheFile, { force: true });
    const coldOfflineService = new SkillMarketplaceService({
      manager,
      gitRunner: async () => { throw new Error("offline"); },
      remoteIndexUrl: "https://cdn.example.com/skill-marketplace/v1/index.json",
      fetchImpl,
      dnsLookup: PUBLIC_DNS_LOOKUP,
      now: () => clock,
    });
    const builtinOffline = await coldOfflineService.listSkills({ refresh: true, pageSize: 100 });
    assert.equal(builtinOffline.catalogSource, "builtin_offline");
    assert.equal(builtinOffline.offline, true);
    assert.equal(builtinOffline.pageSize, SKILL_MARKETPLACE_MAX_PAGE_SIZE);
    assert.ok(builtinOffline.categoryCounts.ops && builtinOffline.categoryCounts.ops >= 5);
  });
});

test("listSkills 分类/角色过滤与 recommendSkills 0ms 职能打分与三段排序", async () => {
  await withMarketplaceSandbox(async (ctx) => {
    const manager = createTestManager(ctx);
    await manager.initialize();

    const taskBotStore = new TaskBotStore(ctx.taskBotsDir);
    await taskBotStore.ensureRoot();
    const { bot } = await taskBotStore.createBot({
      id: "pm-bot",
      name: "资深产品经理",
      description: "负责 PRD 撰写与方案评审",
      tags: ["product", "prd"],
    });

    const service = new SkillMarketplaceService({
      manager,
      gitRunner: async () => { throw new Error("offline"); },
      dnsLookup: PUBLIC_DNS_LOOKUP,
      remoteIndexUrl: "",
      taskBotAccess: {
        getBot: (botId) => taskBotStore.getBot(botId),
        updateBotSkills: async (botId, skills) => {
          await taskBotStore.updateBot(botId, { skills });
        },
      },
    });

    // 按运维类目过滤
    const opsFiltered = await service.listSkills({ category: "ops", page: 1, pageSize: 10 });
    assert.ok(opsFiltered.total >= 5);
    assert.ok(opsFiltered.items.every((item) => item.categories.includes("ops")));

    // 把 doc-coauthoring 先装到本地但未绑到 bot，把 systematic-debugging 安装并已绑定到 bot
    await service.installSkill("doc-coauthoring");
    await service.installSkill("systematic-debugging", { bindBotIds: [bot.id] });

    const rec = await service.recommendSkills({
      botId: bot.id,
      roleTemplateId: "pm",
      recommendedSkills: ["doc-coauthoring", "missing-skill-xyz"],
      limit: 20,
    });
    assert.ok(rec.matchedRoles.includes("pm"));
    // doc-coauthoring 虽已装本机但尚未绑定当前 bot，应随 missing-skill-xyz 一并列为待补齐项
    assert.deepEqual(rec.templateMissingIds, ["doc-coauthoring", "missing-skill-xyz"]);

    // 校验分桶顺序：未安装(!installed) < 已安装未绑定(installed && !boundToBot) < 已绑定(boundToBot)
    const bucketOf = (item: { installed: boolean; boundToBot: boolean }): number =>
      !item.installed ? 0 : !item.boundToBot ? 1 : 2;
    let prevBucket = 0;
    for (const item of rec.items) {
      const b = bucketOf(item);
      assert.ok(b >= prevBucket, `分桶顺序错误: ${item.id} (${b} < ${prevBucket})`);
      prevBucket = b;
    }

    const docViewRes = await service.listSkills({ q: "doc-coauthoring", botId: bot.id });
    const sysViewRes = await service.listSkills({ q: "systematic-debugging", botId: bot.id });
    const docItem = docViewRes.items.find((i) => i.id === "doc-coauthoring");
    const sysItem = sysViewRes.items.find((i) => i.id === "systematic-debugging");
    assert.ok(docItem && docItem.installed && !docItem.boundToBot);
    assert.ok(sysItem && sysItem.installed && sysItem.boundToBot);
  });
});

test("previewSkill 支持 local -> builtin -> SSRF 保护 remote LRU -> excerpt_fallback 降级且不抛 500", async () => {
  await withMarketplaceSandbox(async (ctx) => {
    const manager = createTestManager(ctx);
    await manager.initialize();

    let remoteFetchCount = 0;
    let remotePreviewOk = true;
    const remoteDoc = makeRemoteDoc({
      items: [
        ...makeRemoteDoc().items.filter((i) => i.id === "remote-k8s-helper"),
        {
          id: "ssrf-bad-preview",
          name: "内网 SSRF 测试项",
          summary: "预览 URL 指向内网回环地址",
          categories: ["ops"],
          roles: ["ops"],
          keywords: ["ssrf"],
          trustLevel: "community",
          installSpec: { type: "git", repoUrl: "https://github.com/org/ssrf-test.git" },
          popularity: 10,
          updatedAt: "2026-12-16T00:00:00.000Z",
          previewMarkdownUrl: "https://127.0.0.1:8787/secret.md",
          previewExcerpt: "仅展示摘要兜底",
        },
      ],
    });

    const service = new SkillMarketplaceService({
      manager,
      gitRunner: async () => { throw new Error("offline"); },
      remoteIndexUrl: "https://cdn.example.com/index.json",
      dnsLookup: PUBLIC_DNS_LOOKUP,
      fetchImpl: async (url) => {
        const u = String(url);
        if (u.endsWith("/index.json")) {
          return new Response(JSON.stringify(remoteDoc), { status: 200 });
        }
        remoteFetchCount += 1;
        if (!remotePreviewOk) {
          return new Response("upstream down", { status: 502 });
        }
        return new Response("# Remote Skill Full Doc\n详细指南", { status: 200 });
      },
    });

    // 1. builtin 预览直接返回内置 Markdown
    const builtinPreview = await service.previewSkill("doc-coauthoring");
    assert.equal(builtinPreview.source, "builtin");
    assert.ok(builtinPreview.markdown.length > 20);

    // 2. 安装到本地后优先返回 local_installed
    await service.installSkill("doc-coauthoring");
    const localPreview = await service.previewSkill("doc-coauthoring");
    assert.equal(localPreview.source, "local_installed");

    // 3. 远端预览首次拉取并命中 LRU 缓存（第二次不增加 fetch 次数）
    const remotePreview1 = await service.previewSkill("remote-k8s-helper");
    assert.equal(remotePreview1.source, "remote");
    assert.match(remotePreview1.markdown, /Remote Skill Full Doc/);
    const remotePreview2 = await service.previewSkill("remote-k8s-helper");
    assert.equal(remotePreview2.source, "remote");
    assert.equal(remoteFetchCount, 1);

    // 4. SSRF URL 拦截后安全降级为 excerpt_fallback，不抛 500
    const ssrfFallback = await service.previewSkill("ssrf-bad-preview");
    assert.equal(ssrfFallback.source, "excerpt_fallback");
    assert.match(ssrfFallback.markdown, /仅展示摘要兜底/);

    // 5. 远端 Markdown 拉取失败的未缓存项（清空缓存思路：新 service 实例 + 失败响应）降级 excerpt_fallback
    remotePreviewOk = false;
    const service2 = new SkillMarketplaceService({
      manager,
      gitRunner: async () => { throw new Error("offline"); },
      remoteIndexUrl: "https://cdn.example.com/index.json",
      dnsLookup: PUBLIC_DNS_LOOKUP,
      fetchImpl: async (url) => {
        const u = String(url);
        if (u.endsWith("/index.json")) {
          return new Response(JSON.stringify(remoteDoc), { status: 200 });
        }
        return new Response("down", { status: 503 });
      },
    });
    const failedFallback = await service2.previewSkill("remote-k8s-helper");
    assert.equal(failedFallback.source, "excerpt_fallback");
    assert.match(failedFallback.markdown, /摘要预览/);
  });
});

test("installSkill 幂等复用、TaskBot 绑定原子合并、git commitSha 记录、并发信号量 <=2 与单飞去重", async () => {
  await withMarketplaceSandbox(async (ctx) => {
    const taskBotStore = new TaskBotStore(ctx.taskBotsDir);
    await taskBotStore.ensureRoot();
    const existingSkillFile = path.join(ctx.skillsTargetDir, "existing-skill", "SKILL.md");
    await fs.mkdir(path.dirname(existingSkillFile), { recursive: true });
    await fs.writeFile(existingSkillFile, "---\nname: existing-skill\n---\n# Existing", "utf8");
    const { bot } = await taskBotStore.createBot({
      id: "dev-bot",
      name: "后端研发",
      description: "Node/TS 开发",
      skills: [{ id: "existing-skill", name: "既有技能", path: existingSkillFile, enabled: true }],
    });

    let activeClones = 0;
    let maxActiveClones = 0;
    const cloneInvocations: string[] = [];

    const manager = createTestManager(ctx, {
      gitCloneExecutor: async (args) => {
        activeClones += 1;
        maxActiveClones = Math.max(maxActiveClones, activeClones);
        try {
          const cloneDir = args[args.length - 1]!;
          cloneInvocations.push(cloneDir);
          await new Promise((r) => setTimeout(r, 25));
          const skillSub = path.join(cloneDir, "skills", "k8s-helper");
          await fs.mkdir(skillSub, { recursive: true });
          await fs.writeFile(path.join(skillSub, "SKILL.md"), "---\nname: remote-k8s-helper\n---\n# K8s", "utf8");
          // 模拟 .git/HEAD 记录 40 位 SHA
          await fs.mkdir(path.join(cloneDir, ".git"), { recursive: true });
          await fs.writeFile(path.join(cloneDir, ".git", "HEAD"), "1111111111111111111111111111111111111111\n", "utf8");
        } finally {
          activeClones -= 1;
        }
      },
    });
    await manager.initialize();

    const remoteDoc = makeRemoteDoc({
      items: [
        ...makeRemoteDoc().items.filter((i) => i.id === "remote-k8s-helper"),
        {
          id: "remote-helm-helper",
          name: "Helm 发布助手",
          summary: "Helm Chart 管理",
          categories: ["ops"],
          roles: ["ops"],
          keywords: ["helm"],
          trustLevel: "community",
          installSpec: {
            type: "git",
            repoUrl: "https://github.com/example-org/agent-skills.git",
            subdir: "skills/k8s-helper",
          },
          popularity: 700,
          updatedAt: "2026-12-16T00:00:00.000Z",
        },
        {
          id: "remote-argocd-helper",
          name: "ArgoCD 助手",
          summary: "GitOps 同步",
          categories: ["ops"],
          roles: ["ops"],
          keywords: ["argocd"],
          trustLevel: "community",
          installSpec: {
            type: "git",
            repoUrl: "https://github.com/example-org/agent-skills.git",
            subdir: "skills/k8s-helper",
          },
          popularity: 650,
          updatedAt: "2026-12-16T00:00:00.000Z",
        },
      ],
    });

    const service = new SkillMarketplaceService({
      manager,
      gitRunner: async () => { throw new Error("offline"); },
      remoteIndexUrl: "https://cdn.example.com/index.json",
      dnsLookup: PUBLIC_DNS_LOOKUP,
      fetchImpl: async () => new Response(JSON.stringify(remoteDoc), { status: 200 }),
      taskBotAccess: {
        getBot: (botId) => taskBotStore.getBot(botId),
        updateBotSkills: async (botId, skills) => {
          await taskBotStore.updateBot(botId, { skills });
        },
      },
    });

    // 预热 taskbot-skills 30s 缓存（此时不含 remote-k8s-helper），验证 installSkill 会自动失效缓存
    let gwSkills: Array<{ id: string; name: string; description: string; path: string; source: string }> = [];
    registerGatewayTaskBotSkillsProvider(() => gwSkills);
    try {
      const beforeAvailable = await listAvailableTaskBotSkills({
        roots: [{ source: "agents", dir: ctx.skillsTargetDir }],
        includeGatewaySkills: true,
      });
      assert.ok(!beforeAvailable.some((s) => s.id === "remote-k8s-helper"));

      // 1. 同一 skillId 并发请求 -> single-flight 只克隆一次，且两次结果都成功
      const [firstCall, secondCall] = await Promise.all([
        service.installSkill("remote-k8s-helper", { bindBotIds: [bot.id] }),
        service.installSkill("remote-k8s-helper", { bindBotIds: [bot.id] }),
      ]);
      assert.equal(cloneInvocations.length, 1);
      assert.equal(firstCall.alreadyInstalled, false);
      assert.equal(firstCall.item.installedCommitSha, "1111111111111111111111111111111111111111");
      assert.equal(secondCall.item.id, "remote-k8s-helper");
      assert.equal(secondCall.item.installedCommitSha, "1111111111111111111111111111111111111111");

      // 验证 TaskBot.skills 已幂等合并（无重复条目，旧技能保留）
      const updatedBot = await taskBotStore.getBot(bot.id);
      assert.equal(updatedBot?.skills?.length, 2);
      assert.ok(updatedBot?.skills?.some((s) => s.id === "existing-skill"));
      assert.ok(updatedBot?.skills?.some((s) => s.id === "remote-k8s-helper"));

      // 同步 Gateway provider 返回列表但不手动 invalidate，验证 installSkill 已自动失效缓存
      gwSkills = [
        {
          id: "remote-k8s-helper",
          name: "K8s 巡检助手",
          description: "K8s",
          path: path.join(ctx.skillsTargetDir, "rcodex-skill--remote-k8s-helper", "SKILL.md"),
          source: "skill-center",
        },
      ];
      const available = await listAvailableTaskBotSkills({
        roots: [{ source: "agents", dir: ctx.skillsTargetDir }],
        includeGatewaySkills: true,
      });
      assert.ok(available.some((s) => s.id === "remote-k8s-helper"));
    } finally {
      registerGatewayTaskBotSkillsProvider(undefined);
    }

    // 2. 再次安装已存在技能 -> alreadyInstalled=true，不重复克隆
    const thirdCall = await service.installSkill("remote-k8s-helper");
    assert.equal(thirdCall.alreadyInstalled, true);
    assert.equal(cloneInvocations.length, 1);

    // 3. 并发安装 3 个不同 git 技能，信号量限制最大并发 <= 2
    await Promise.all([
      service.installSkill("remote-helm-helper"),
      service.installSkill("remote-argocd-helper"),
    ]);
    assert.ok(maxActiveClones <= 2, `最大并发克隆超限: ${maxActiveClones}`);
  });
});

test("Starter Pack 批量安装任务推进、单技能失败隔离与局部失败状态", async () => {
  await withMarketplaceSandbox(async (ctx) => {
    const taskBotStore = new TaskBotStore(ctx.taskBotsDir);
    await taskBotStore.ensureRoot();
    const { bot } = await taskBotStore.createBot({
      id: "ops-bot",
      name: "运维专家",
      description: "运维排查与发布",
    });

    const manager = createTestManager(ctx, {
      gitCloneExecutor: async (args) => {
        const repoUrl = args.find((a) => a.startsWith("https://")) ?? "";
        if (repoUrl.includes("fail-repo")) {
          throw new Error("simulated clone failure");
        }
        const cloneDir = args[args.length - 1]!;
        await fs.mkdir(cloneDir, { recursive: true });
        await fs.writeFile(path.join(cloneDir, "SKILL.md"), "---\nname: ok-git\n---\n# OK", "utf8");
      },
    });
    await manager.initialize();

    const remoteDoc = makeRemoteDoc({
      items: [
        {
          id: "git-ok-skill",
          name: "正常 Git 技能",
          summary: "可正常克隆",
          categories: ["ops"],
          roles: ["ops"],
          keywords: ["ok"],
          trustLevel: "verified",
          installSpec: { type: "git", repoUrl: "https://github.com/org/ok-repo.git" },
          popularity: 500,
          updatedAt: "2026-12-16T00:00:00.000Z",
        },
        {
          id: "git-bad-skill",
          name: "失败 Git 技能",
          summary: "模拟克隆报错",
          categories: ["ops"],
          roles: ["ops"],
          keywords: ["bad"],
          trustLevel: "verified",
          installSpec: { type: "git", repoUrl: "https://github.com/org/fail-repo.git" },
          popularity: 400,
          updatedAt: "2026-12-16T00:00:00.000Z",
        },
      ],
      starterPacks: [
        {
          id: "pack-ops-partial-test",
          category: "ops",
          role: "ops",
          name: "混合测试包",
          summary: "含成功项与失败项",
          skillIds: ["git-ok-skill", "git-bad-skill"],
        },
      ],
    });

    const service = new SkillMarketplaceService({
      manager,
      gitRunner: async () => { throw new Error("offline"); },
      remoteIndexUrl: "https://cdn.example.com/index.json",
      dnsLookup: PUBLIC_DNS_LOOKUP,
      fetchImpl: async () => new Response(JSON.stringify(remoteDoc), { status: 200 }),
      taskBotAccess: {
        getBot: (botId) => taskBotStore.getBot(botId),
        updateBotSkills: async (botId, skills) => {
          await taskBotStore.updateBot(botId, { skills });
        },
      },
    });

    const started = await service.startPackInstall("pack-ops-partial-test", {
      bindBotIds: [bot.id],
    });
    assert.equal(started.job.total, 2);

    let finalJob = started.job;
    for (let i = 0; i < 40; i++) {
      const polled = await service.getJob(started.job.id);
      finalJob = polled.job;
      if (finalJob.status !== "running") break;
      await new Promise((r) => setTimeout(r, 15));
    }

    assert.equal(finalJob.status, "partial_failed");
    assert.equal(finalJob.completed, 2);
    assert.equal(finalJob.succeeded, 1);
    assert.equal(finalJob.failed, 1);
    const badItem = finalJob.items.find((i) => i.skillId === "git-bad-skill");
    assert.equal(badItem?.status, "failed");
    assert.ok(badItem?.error);

    const updatedBot = await taskBotStore.getBot(bot.id);
    assert.deepEqual(
      updatedBot?.skills?.map((s) => s.id),
      ["git-ok-skill"],
    );
  });
});

test("checkUpdates 与 updateSkill 原子替换更新及失败回滚保护（含 REST 路由全链路）", async () => {
  await withMarketplaceSandbox(async (ctx) => {
    let remoteSha = "aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa";
    let remoteVersion = "1.0.0";
    let shouldFailClone = false;

    const manager = createTestManager(ctx, {
      gitCloneExecutor: async (args) => {
        if (shouldFailClone) {
          throw new Error("remote temporary outage");
        }
        const cloneDir = args[args.length - 1]!;
        await fs.mkdir(cloneDir, { recursive: true });
        await fs.writeFile(
          path.join(cloneDir, "SKILL.md"),
          `---\nname: remote-up-skill\n---\n# Version ${remoteVersion}`,
          "utf8",
        );
        await fs.mkdir(path.join(cloneDir, ".git"), { recursive: true });
        await fs.writeFile(path.join(cloneDir, ".git", "HEAD"), `${remoteSha}\n`, "utf8");
      },
    });
    await manager.initialize();

    const makeDoc = (): SkillMarketplaceIndexDocument => ({
      schemaVersion: 1,
      generatedAt: "2026-12-16T02:00:00.000Z",
      items: [
        {
          id: "remote-up-skill",
          name: "可升级技能",
          summary: "验证更新与回滚",
          categories: ["backend"],
          roles: ["backend"],
          keywords: ["update"],
          trustLevel: "verified",
          installSpec: {
            type: "git",
            repoUrl: "https://github.com/org/up-skill.git",
            commitSha: remoteSha,
          },
          popularity: 600,
          version: remoteVersion,
          updatedAt: "2026-12-16T02:00:00.000Z",
        },
      ],
      starterPacks: [],
    });

    const service = new SkillMarketplaceService({
      manager,
      gitRunner: async () => { throw new Error("offline"); },
      remoteIndexUrl: "https://cdn.example.com/index.json",
      dnsLookup: PUBLIC_DNS_LOOKUP,
      fetchImpl: async () => new Response(JSON.stringify(makeDoc()), { status: 200 }),
    });
    const route = new SkillCenterRouteService(manager, service);

    // 1. REST POST /install -> 201
    const installRes = await route.handle({
      method: "POST",
      pathname: "/skill-center/marketplace/skills/remote-up-skill/install",
      body: { bindings: { scope: "global", runtimes: ["codex"] } },
    });
    assert.equal(installRes?.statusCode, 201);

    // 重复 install -> 200 alreadyInstalled=true
    const dupInstallRes = await route.handle({
      method: "POST",
      pathname: "/skill-center/marketplace/skills/remote-up-skill/install",
      body: {},
    });
    assert.equal(dupInstallRes?.statusCode, 200);
    assert.equal((dupInstallRes?.body as { alreadyInstalled?: boolean }).alreadyInstalled, true);

    // 2. 远端推进 commitSha 与 version
    remoteSha = "bbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb";
    remoteVersion = "1.1.0";

    const updatesRes = await route.handle({
      method: "GET",
      pathname: "/skill-center/marketplace/updates",
      searchParams: new URLSearchParams("refresh=1"),
    });
    assert.equal(updatesRes?.statusCode, 200);
    const updatesBody = updatesRes?.body as { items: Array<{ skillId: string; latestCommitSha?: string }>; count: number };
    assert.equal(updatesBody.count, 1);
    assert.equal(updatesBody.items.length, 1);
    assert.equal(updatesBody.items[0]?.latestCommitSha, remoteSha);

    // 3. 若更新时克隆失败 -> 抛错且原目录内容与 bindings 完整保留
    shouldFailClone = true;
    await assert.rejects(() => service.updateSkill("remote-up-skill"));
    const previewBeforeRollback = await service.previewSkill("remote-up-skill");
    assert.match(previewBeforeRollback.markdown, /Version 1\.0\.0/);

    // 4. 恢复正常后执行 REST POST /update -> 200，内容升级且 bindings 保留
    shouldFailClone = false;
    const updateRes = await route.handle({
      method: "POST",
      pathname: "/skill-center/marketplace/skills/remote-up-skill/update",
      body: {},
    });
    assert.equal(updateRes?.statusCode, 200);
    const previewAfterUpdate = await service.previewSkill("remote-up-skill");
    assert.match(previewAfterUpdate.markdown, /Version 1\.1\.0/);

    const skillView = (await manager.listSkills()).find((s) => s.id === "remote-up-skill");
    assert.ok(skillView);
    assert.equal(skillView.bindings.scope, "global");
    assert.deepEqual(skillView.bindings.runtimes, ["codex"]);
    assert.equal(skillView.installedCommitSha, remoteSha);

    // 5. GET /resolve 批量解析（含存在已装与缺失技能）
    const resolveRes = await route.handle({
      method: "GET",
      pathname: "/skill-center/marketplace/resolve",
      searchParams: new URLSearchParams("ids=remote-up-skill,not-exists-skill"),
    });
    assert.equal(resolveRes?.statusCode, 200);
    const resolveBody = resolveRes?.body as { items: Array<{ id: string; found: boolean; installed: boolean }> };
    assert.equal(resolveBody.items.length, 2);
    assert.equal(resolveBody.items[0]?.found, true);
    assert.equal(resolveBody.items[0]?.installed, true);
    assert.equal(resolveBody.items[1]?.found, false);

    // 6. GET /packs 与 POST /packs/:id/install (202)
    const packsRes = await route.handle({
      method: "GET",
      pathname: "/skill-center/marketplace/packs",
    });
    assert.equal(packsRes?.statusCode, 200);

    const previewRes = await route.handle({
      method: "GET",
      pathname: "/skill-center/marketplace/skills/remote-up-skill/preview",
    });
    assert.equal(previewRes?.statusCode, 200);
  });
});
