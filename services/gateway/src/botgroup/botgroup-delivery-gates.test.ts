import assert from "node:assert/strict";
import { execFileSync, spawn } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";
import {
  buildReadOnlyGitPushGuardEnv,
  consumeScopedApprovalToken,
  consumeScopedApprovalTokenAtomic,
  createGitCommitResolver,
  DELIVERY_GATE_ERROR_HTTP_STATUS,
  detectUnverifiedCommitShaClaims,
  diffRemoteRefsSnapshot,
  evaluateUncommittedDeliveryGate,
  FileScopedApprovalTokenStore,
  formatVerifiedGitEvidence,
  MAX_GIT_EVIDENCE_CHARS,
  parseRemoteRefsSnapshot,
  verifyScopedApprovalToken,
  type ScopedApprovalRequest,
  type ScopedApprovalToken,
} from "../test-support/botgroup-delivery-gates.test.js";

const FULL_SHA_A = "a1b2c3d4e1234567890abcdef1234567890abcde";
const FULL_SHA_B = "1a2b3c4d5e6f7890abcdef1234567890abcdef12";

function makeValidToken(overrides: Partial<ScopedApprovalToken> = {}): ScopedApprovalToken {
  return {
    tokenId: "tok-prod-001",
    groupId: "rcodex",
    actorBotId: "ops-1",
    taskId: "rcodex:2717",
    policyVersion: 2,
    action: "deploy.production",
    repo: "example/sample-repo",
    branch: "main",
    commitSha: FULL_SHA_A,
    env: "prod",
    expiresAt: "2026-12-25T02:00:00.000Z",
    status: "active",
    consumedAt: null,
    ...overrides,
  };
}

function makeValidRequest(overrides: Partial<ScopedApprovalRequest> = {}): ScopedApprovalRequest {
  return {
    groupId: "rcodex",
    actorBotId: "ops-1",
    taskId: "rcodex:2717",
    policyVersion: 2,
    action: "deploy.production",
    repo: "example/sample-repo",
    branch: "main",
    commitSha: FULL_SHA_A,
    env: "prod",
    now: "2026-12-25T01:30:00.000Z",
    ...overrides,
  };
}

test("错误码 HTTP 状态建议常量固定符合契约", () => {
  assert.equal(DELIVERY_GATE_ERROR_HTTP_STATUS.delivery_uncommitted_changes, 422);
  assert.equal(DELIVERY_GATE_ERROR_HTTP_STATUS.commit_unverified, 422);
  assert.equal(DELIVERY_GATE_ERROR_HTTP_STATUS.approval_required, 403);
  assert.equal(DELIVERY_GATE_ERROR_HTTP_STATUS.approval_expired, 409);
});

test("未提交交付门禁：区分 shadow / enforced，缺失 Git 证据禁止默认视为 clean", () => {
  const blocked = evaluateUncommittedDeliveryGate({
    commitState: "uncommitted",
    uncommittedCount: 3,
    handoffIntent: "review",
    deliveryGatesMode: "enforced",
  });
  assert.equal(blocked.allowed, false);
  assert.equal(blocked.blocked, true);
  assert.equal(blocked.code, "delivery_uncommitted_changes");
  assert.equal(blocked.httpStatus, 422);

  const shadow = evaluateUncommittedDeliveryGate({
    commitState: "partial",
    uncommittedCount: 1,
    handoffIntent: "qa",
    deliveryGatesMode: "shadow",
  });
  assert.equal(shadow.allowed, true);
  assert.equal(shadow.blocked, false);
  assert.equal(shadow.code, "delivery_uncommitted_changes");
  assert.equal(shadow.httpStatus, 422);

  // 缺失 Git 证据（undefined / unknown / collectionFailed / evidenceMissing）严禁默认按 clean 放行
  for (const input of [
    { commitState: undefined, handoffIntent: "review" as const, deliveryGatesMode: "enforced" as const },
    { commitState: null, handoffIntent: "ops" as const, deliveryGatesMode: "enforced" as const },
    { commitState: "unknown" as const, handoffIntent: "qa" as const, deliveryGatesMode: "enforced" as const },
    { commitState: "clean" as const, collectionFailed: true, evidenceError: "git status 超时", handoffIntent: "review" as const, deliveryGatesMode: "enforced" as const },
    { commitState: "committed" as const, evidenceMissing: true, handoffIntent: "merge" as const, deliveryGatesMode: "enforced" as const },
  ]) {
    const res = evaluateUncommittedDeliveryGate(input);
    assert.equal(res.allowed, false);
    assert.equal(res.blocked, true);
    assert.equal(res.evidenceMissing, true);
    assert.equal(res.commitState, "unknown");
    assert.equal(res.code, "delivery_uncommitted_changes");
    assert.equal(res.httpStatus, 422);
  }

  // shadow 模式下缺失 Git 证据记告警但暂不阻断
  const missingShadow = evaluateUncommittedDeliveryGate({
    commitState: undefined,
    handoffIntent: "review",
    deliveryGatesMode: "shadow",
  });
  assert.equal(missingShadow.allowed, true);
  assert.equal(missingShadow.blocked, false);
  assert.equal(missingShadow.evidenceMissing, true);
  assert.equal(missingShadow.code, "delivery_uncommitted_changes");
  assert.equal(missingShadow.httpStatus, 422);

  const infoBypass = evaluateUncommittedDeliveryGate({
    commitState: undefined,
    handoffIntent: "info",
    deliveryGatesMode: "enforced",
  });
  assert.equal(infoBypass.allowed, true);
  assert.equal(infoBypass.code, null);
  assert.equal(infoBypass.httpStatus, null);

  const committed = evaluateUncommittedDeliveryGate({
    commitState: "committed",
    uncommittedCount: 0,
    handoffIntent: "ops",
    deliveryGatesMode: "enforced",
  });
  assert.equal(committed.allowed, true);
  assert.equal(committed.code, null);
  assert.equal(committed.httpStatus, null);
});

test("Git 证据胶囊严格单行且不超过 160 字符", () => {
  const capsule = formatVerifiedGitEvidence({
    branch: "feat/very-long-branch-name-".repeat(8),
    headSha: "1a2b3c4d5e6f7890",
    commits: ["1a2b3c4d", "5e6f7890", { shortHash: "abcdef1" }],
    changedFilesCount: 5,
    commitState: "partial",
    uncommittedCount: 2,
  });
  assert.ok(capsule.length <= MAX_GIT_EVIDENCE_CHARS, `实际长度 ${capsule.length}`);
  assert.doesNotMatch(capsule, /[\r\n]/);
  assert.match(capsule, /^\[GIT\] branch=/);
  assert.match(capsule, /head=1a2b3c4/);
  assert.match(capsule, /files=5/);
  assert.match(capsule, /uncommitted=2/);
});

test("虚假与跨分支/非唯一 commit SHA 检测：禁止双向宽松前缀匹配，必须唯一解析且归属目标任务分支", async (t) => {
  // 1. 过滤 UUID / 颜色码 / 纯数字 / 占位符，并拒绝短 SHA 注入与歧义前缀
  const collidingSha1 = "1a2b3c4d11111111111111111111111111111111";
  const collidingSha2 = "1a2b3c4d22222222222222222222222222222222";
  const uniqueSha = FULL_SHA_A;
  const text1 = [
    "配色 #ffaa00 与 #1a2b3c4d 不应误报；",
    "任务 ID 550e8400-e29b-41d4-a716-446655440000 与时间戳 1700000000 不应误报；",
    "占位符 aaaaaaa 不应误报；",
    "唯一提交 a1b2c3d4e 已落地，歧义前缀 1a2b3c4d 与伪造长串 9876feddeadbeef 未通过。",
  ].join(" ");

  const report1 = await detectUnverifiedCommitShaClaims(text1, {
    // 故意混入短 SHA "9876fed" 验证不再被双向 startsWith 误放行
    knownValidShas: [uniqueSha, collidingSha1, collidingSha2, "9876fed"],
  });
  assert.equal(report1.code, "commit_unverified");
  assert.equal(report1.httpStatus, 422);
  assert.deepEqual(report1.verifiedShas, ["a1b2c3d4e"]);
  assert.equal(report1.resolvedShas["a1b2c3d4e"], uniqueSha);
  assert.deepEqual(report1.unverifiedShas, ["1a2b3c4d", "9876feddeadbeef"]);
  assert.equal(report1.unverifiedReasons["1a2b3c4d"], "ambiguous");
  assert.equal(report1.unverifiedReasons["9876feddeadbeef"], "not_found");

  // 2. 真实 Git 仓库唯一解析 + 任务分支归属校验（同仓其他分支提交必须判 commit_unverified / 422）
  const repoDir = fs.mkdtempSync(path.join(os.tmpdir(), "rcodex-gate-commit-branch-"));
  t.after(() => fs.rmSync(repoDir, { recursive: true, force: true }));
  execFileSync("git", ["init", "-b", "feat/task-a"], { cwd: repoDir });
  execFileSync("git", ["config", "user.name", "Test Bot"], { cwd: repoDir });
  execFileSync("git", ["config", "user.email", "test@example.com"], { cwd: repoDir });

  fs.writeFileSync(path.join(repoDir, "a.txt"), "base\n", "utf8");
  execFileSync("git", ["add", "a.txt"], { cwd: repoDir });
  execFileSync("git", ["commit", "-m", "base"], { cwd: repoDir });

  // 在目标任务分支 feat/task-a 上制造提交
  fs.writeFileSync(path.join(repoDir, "a.txt"), "task-a\n", "utf8");
  execFileSync("git", ["add", "a.txt"], { cwd: repoDir });
  execFileSync("git", ["commit", "-m", "task-a commit"], { cwd: repoDir });
  const taskASha = execFileSync("git", ["rev-parse", "HEAD"], { cwd: repoDir, encoding: "utf8" }).trim();

  // 切到另一分支 feat/other-branch 制造跨分支提交
  execFileSync("git", ["checkout", "-b", "feat/other-branch", "HEAD~1"], { cwd: repoDir });
  fs.writeFileSync(path.join(repoDir, "b.txt"), "other\n", "utf8");
  execFileSync("git", ["add", "b.txt"], { cwd: repoDir });
  execFileSync("git", ["commit", "-m", "other branch commit"], { cwd: repoDir });
  const otherBranchSha = execFileSync("git", ["rev-parse", "HEAD"], { cwd: repoDir, encoding: "utf8" }).trim();

  const resolver = createGitCommitResolver(repoDir, "feat/task-a");
  const report2 = await detectUnverifiedCommitShaClaims(
    `本分支提交 ${taskASha.slice(0, 9)}，跨分支提交 ${otherBranchSha.slice(0, 9)}，不存在提交 2b3c4d5e。`,
    {
      targetBranch: "feat/task-a",
      resolveCommitFn: resolver,
    },
  );
  assert.equal(report2.code, "commit_unverified");
  assert.equal(report2.httpStatus, 422);
  assert.deepEqual(report2.verifiedShas, [taskASha.slice(0, 9)]);
  assert.equal(report2.resolvedShas[taskASha.slice(0, 9)], taskASha);
  assert.deepEqual(report2.unverifiedShas, [otherBranchSha.slice(0, 9), "2b3c4d5e"]);
  assert.equal(report2.unverifiedReasons[otherBranchSha.slice(0, 9)], "wrong_branch");
  assert.equal(report2.unverifiedReasons["2b3c4d5e"], "not_found");

  // 3. 防命令行选项注入：以 `-` 开头或含 `..` 的 targetBranch 必须被拒绝
  const injectedBranchRes = await resolver(taskASha, { targetBranch: "--all" });
  assert.equal(injectedBranchRes?.belongsToTargetBranch, false);
  assert.equal(injectedBranchRes?.reason, "invalid_branch");
  const traversalBranchRes = await resolver(taskASha, { targetBranch: "main..HEAD" });
  assert.equal(traversalBranchRes?.belongsToTargetBranch, false);
  assert.equal(traversalBranchRes?.reason, "invalid_branch");
});

test("只读 push 防护环境：保留既有 GIT_CONFIG_*，真实临时仓库拦截 git push 且放行 git commit", (t) => {
  const tmpRoot = fs.mkdtempSync(path.join(os.tmpdir(), "rcodex-gate-git-"));
  t.after(() => fs.rmSync(tmpRoot, { recursive: true, force: true }));

  const bareRemote = path.join(tmpRoot, "remote.git");
  const workRepo = path.join(tmpRoot, "work");
  execFileSync("git", ["init", "--bare", bareRemote]);
  execFileSync("git", ["clone", bareRemote, workRepo]);
  execFileSync("git", ["-C", workRepo, "config", "user.name", "Test Bot"]);
  execFileSync("git", ["-C", workRepo, "config", "user.email", "test@example.com"]);

  const baseEnv: NodeJS.ProcessEnv = {
    ...process.env,
    GIT_CONFIG_COUNT: "1",
    GIT_CONFIG_KEY_0: "advice.detachedHead",
    GIT_CONFIG_VALUE_0: "false",
  };
  const guard = buildReadOnlyGitPushGuardEnv(baseEnv, { tempParentDir: tmpRoot });
  t.after(() => guard.cleanup());

  assert.equal(guard.configIndex, 1);
  assert.equal(guard.env.GIT_CONFIG_COUNT, "2");
  assert.equal(guard.env.GIT_CONFIG_KEY_0, "advice.detachedHead");
  assert.equal(guard.env.GIT_CONFIG_VALUE_0, "false");
  assert.equal(guard.env.GIT_CONFIG_KEY_1, "core.hooksPath");
  assert.equal(guard.env.GIT_CONFIG_VALUE_1, guard.hooksDir);

  fs.writeFileSync(path.join(workRepo, "hello.txt"), "world\n", "utf8");
  execFileSync("git", ["-C", workRepo, "add", "hello.txt"], { env: guard.env });
  execFileSync("git", ["-C", workRepo, "commit", "-m", "测试本地提交"], { env: guard.env });
  const statusOut = execFileSync("git", ["-C", workRepo, "status", "--short"], {
    env: guard.env,
    encoding: "utf8",
  });
  assert.equal(statusOut.trim(), "");

  assert.throws(
    () => execFileSync("git", ["-C", workRepo, "push", "origin", "HEAD"], {
      env: guard.env,
      stdio: "pipe",
    }),
    (err: unknown) => {
      const stderr = String((err as { stderr?: Buffer }).stderr ?? "");
      return stderr.includes("已拦截未经授权的 git push");
    },
  );

  guard.cleanup();
  guard.cleanup();
  assert.equal(fs.existsSync(guard.hooksDir), false);
});

test("refs/remotes 快照对比：精准识别新增、前移与删除", () => {
  const before = [
    "1111111111111111111111111111111111111111 commit\trefs/remotes/origin/main",
    "2222222222222222222222222222222222222222 commit\trefs/remotes/origin/feat-old",
    "3333333333333333333333333333333333333333 symref\trefs/remotes/origin/HEAD",
  ].join("\n");
  const after = [
    "4444444444444444444444444444444444444444 refs/remotes/origin/main",
    "5555555555555555555555555555555555555555 refs/remotes/origin/feat-new",
  ].join("\n");

  const parsedBefore = parseRemoteRefsSnapshot(before);
  assert.equal(parsedBefore.has("refs/remotes/origin/HEAD"), false);

  const diff = diffRemoteRefsSnapshot(before, after);
  assert.equal(diff.hasUnauthorizedChanges, true);
  assert.equal(diff.code, "unauthorized_remote_ref_change");
  assert.equal(diff.httpStatus, 403);
  assert.deepEqual(diff.added, [{ ref: "refs/remotes/origin/feat-new", sha: "5555555555555555555555555555555555555555" }]);
  assert.deepEqual(diff.updated, [{
    ref: "refs/remotes/origin/main",
    beforeSha: "1111111111111111111111111111111111111111",
    afterSha: "4444444444444444444444444444444444444444",
  }]);
  assert.deepEqual(diff.deleted, [{ ref: "refs/remotes/origin/feat-old", sha: "2222222222222222222222222222222222222222" }]);

  const allowedDiff = diffRemoteRefsSnapshot(before, after, {
    allowedRefs: ["refs/remotes/origin/main", "refs/remotes/origin/feat-new", "refs/remotes/origin/feat-old"],
  });
  assert.equal(allowedDiff.hasUnauthorizedChanges, false);
  assert.equal(allowedDiff.code, null);
  assert.equal(allowedDiff.httpStatus, null);
});

test("审批令牌强契约校验：必填字段、40位SHA、未知action、空作用域与过期状态拦截", () => {
  const token = makeValidToken();
  const request = makeValidRequest();

  assert.equal(verifyScopedApprovalToken(null, request).code, "approval_required");
  assert.equal(verifyScopedApprovalToken(null, request).httpStatus, 403);

  // 必填字段与空作用域拒收
  assert.equal(verifyScopedApprovalToken(makeValidToken({ tokenId: "   " }), request).code, "approval_required");
  assert.equal(verifyScopedApprovalToken(makeValidToken({ groupId: "" }), request).code, "approval_required");
  assert.equal(verifyScopedApprovalToken(makeValidToken({ actorBotId: "" }), request).code, "approval_required");
  assert.equal(verifyScopedApprovalToken(makeValidToken({ taskId: "" }), request).code, "approval_required");
  assert.equal(verifyScopedApprovalToken(makeValidToken({ policyVersion: 0 }), request).code, "approval_required");
  assert.equal(verifyScopedApprovalToken(makeValidToken({ repo: "" }), request).code, "approval_required");
  assert.equal(verifyScopedApprovalToken(makeValidToken({ branch: "" }), request).code, "approval_required");
  assert.equal(verifyScopedApprovalToken(makeValidToken({ env: "" }), request).code, "approval_required");

  // 未知 action 拒收
  assert.equal(
    verifyScopedApprovalToken(
      makeValidToken({ action: "shell.exec" as never }),
      makeValidRequest({ action: "shell.exec" as never }),
    ).code,
    "approval_required",
  );

  // 短 SHA 拒收（必须完整 40 位 hex）
  assert.equal(
    verifyScopedApprovalToken(
      makeValidToken({ commitSha: "a1b2c3d4e" }),
      makeValidRequest({ commitSha: "a1b2c3d4e" }),
    ).code,
    "approval_required",
  );

  // 绑定字段不匹配拒收
  assert.equal(verifyScopedApprovalToken(token, makeValidRequest({ groupId: "other" })).code, "approval_required");
  assert.equal(verifyScopedApprovalToken(token, makeValidRequest({ actorBotId: "bot-2" })).code, "approval_required");
  assert.equal(verifyScopedApprovalToken(token, makeValidRequest({ taskId: "rcodex:9999" })).code, "approval_required");
  assert.equal(verifyScopedApprovalToken(token, makeValidRequest({ policyVersion: 3 })).code, "approval_required");
  assert.equal(verifyScopedApprovalToken(token, makeValidRequest({ commitSha: FULL_SHA_B })).code, "approval_required");
  assert.equal(verifyScopedApprovalToken(token, makeValidRequest({ action: "git.merge_main" })).code, "approval_required");
  assert.equal(verifyScopedApprovalToken(token, makeValidRequest({ branch: "dev" })).code, "approval_required");

  // 过期与待核对态返回 approval_expired / 409
  const expired = verifyScopedApprovalToken(token, makeValidRequest({ now: "2026-12-25T02:00:00.000Z" }));
  assert.equal(expired.code, "approval_expired");
  assert.equal(expired.httpStatus, 409);

  const pendingReconcile = verifyScopedApprovalToken(makeValidToken({ status: "pending_reconcile" }), request);
  assert.equal(pendingReconcile.code, "approval_expired");
  assert.equal(pendingReconcile.httpStatus, 409);

  const { result, consumedToken } = consumeScopedApprovalToken(token, request);
  assert.equal(result.allowed, true);
  assert.equal(consumedToken?.status, "consumed");
  assert.ok(consumedToken?.consumedAt);
  assert.equal(verifyScopedApprovalToken(consumedToken, request).code, "approval_expired");
});

test("原子条件消费：Promise.all 并发仅 1 次成功、进程重启后防重放、崩溃落盘 pending_reconcile 禁止自动重放", async (t) => {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "rcodex-gate-token-store-"));
  t.after(() => fs.rmSync(tmpDir, { recursive: true, force: true }));
  const storeFile = path.join(tmpDir, "approval-tokens.json");

  const store = new FileScopedApprovalTokenStore(storeFile);
  const token = makeValidToken({ tokenId: "tok-concurrent-1" });
  const request = makeValidRequest();
  await store.putToken(token);

  // 禁止重复写入覆盖已存在 tokenId
  await assert.rejects(() => store.putToken(token), /approval_token_already_exists/);

  // 1. 并发 8 路 Promise.all 抢消费同一 tokenId，必须且仅有 1 次获得执行权
  let execCount = 0;
  const outcomes = await Promise.all(
    Array.from({ length: 8 }, () =>
      consumeScopedApprovalTokenAtomic(store, token.tokenId, request, {
        execute: async () => {
          execCount += 1;
          await new Promise((resolve) => setTimeout(resolve, 10));
          return "deployed-ok";
        },
      }),
    ),
  );
  const winners = outcomes.filter((o) => o.acquired);
  const losers = outcomes.filter((o) => !o.acquired);
  assert.equal(winners.length, 1);
  assert.equal(execCount, 1);
  assert.equal(winners[0]!.executionResult, "deployed-ok");
  assert.equal(winners[0]!.token?.status, "consumed");
  assert.equal(losers.length, 7);
  for (const loser of losers) {
    assert.equal(loser.result.code, "approval_expired");
    assert.equal(loser.result.httpStatus, 409);
  }

  // 2. 模拟进程重启：重新实例化 FileScopedApprovalTokenStore，消费同一 tokenId 必须防重放
  const restartedStore = new FileScopedApprovalTokenStore(storeFile);
  const replay = await consumeScopedApprovalTokenAtomic(restartedStore, token.tokenId, request);
  assert.equal(replay.acquired, false);
  assert.equal(replay.result.code, "approval_expired");
  assert.equal(replay.result.httpStatus, 409);
  assert.equal((await restartedStore.getToken(token.tokenId))?.status, "consumed");

  // 3. 崩溃保护：执行中途抛错（或进程中断）后落盘 pending_reconcile，重启后禁止自动重放
  const crashToken = makeValidToken({ tokenId: "tok-crash-reconcile" });
  await restartedStore.putToken(crashToken);
  const crashOutcome = await consumeScopedApprovalTokenAtomic(restartedStore, crashToken.tokenId, request, {
    execute: async () => {
      throw new Error("remote_timeout_after_push");
    },
  });
  assert.equal(crashOutcome.acquired, true);
  assert.ok(crashOutcome.executionError instanceof Error);
  assert.equal(crashOutcome.token?.status, "pending_reconcile");
  assert.equal(crashOutcome.token?.reconcileReason, "remote_timeout_after_push");

  const afterCrashRestartStore = new FileScopedApprovalTokenStore(storeFile);
  const loadedCrash = await afterCrashRestartStore.getToken(crashToken.tokenId);
  assert.equal(loadedCrash?.status, "pending_reconcile");

  let replayedExec = 0;
  const retryAfterCrash = await consumeScopedApprovalTokenAtomic(
    afterCrashRestartStore,
    crashToken.tokenId,
    request,
    {
      execute: async () => {
        replayedExec += 1;
      },
    },
  );
  assert.equal(retryAfterCrash.acquired, false);
  assert.equal(replayedExec, 0);
  assert.equal(retryAfterCrash.result.code, "approval_expired");
  assert.equal(retryAfterCrash.result.httpStatus, 409);

  // 4. 状态机收紧：禁止把 active 或 expired 令牌直接 finalize 为 consumed
  const activeOnlyToken = makeValidToken({ tokenId: "tok-active-only" });
  await afterCrashRestartStore.putToken(activeOnlyToken);
  await assert.rejects(
    () => afterCrashRestartStore.finalizeTokenStatus(activeOnlyToken.tokenId, "consumed"),
    /approval_token_invalid_transition:active->consumed/,
  );

  // 5. 损坏持久化文件必须 fail-closed 抛错，绝不静默清空历史记录造成重放
  const badJsonFile = path.join(tmpDir, "corrupted-json.json");
  fs.writeFileSync(badJsonFile, "{broken json", "utf8");
  const badJsonStore = new FileScopedApprovalTokenStore(badJsonFile);
  await assert.rejects(() => badJsonStore.getToken("any"), /approval_token_store_corrupted/);

  const badSchemaFile = path.join(tmpDir, "corrupted-schema.json");
  fs.writeFileSync(badSchemaFile, JSON.stringify({ schemaVersion: 2, foo: "bar" }), "utf8");
  const badSchemaStore = new FileScopedApprovalTokenStore(badSchemaFile);
  await assert.rejects(() => badSchemaStore.putToken(makeValidToken({ tokenId: "tok-x" })), /approval_token_store_corrupted/);

  // 5.1 逐条记录完整性校验：外层 schema 合法但单条令牌记录遭篡改/损坏时同样 fail-closed
  for (const [caseName, mutated] of [
    ["status_invalid", { ...makeValidToken({ tokenId: "tok-bad" }), status: "hacked", updatedAt: "2026-12-25T01:00:00.000Z" }],
    ["sha_short", { ...makeValidToken({ tokenId: "tok-bad", commitSha: "bee0b0f" }), updatedAt: "2026-12-25T01:00:00.000Z" }],
    ["key_mismatch", { ...makeValidToken({ tokenId: "tok-other" }), updatedAt: "2026-12-25T01:00:00.000Z" }],
    ["consumed_missing_ts", { ...makeValidToken({ tokenId: "tok-bad", status: "consumed", consumedAt: null }), updatedAt: "2026-12-25T01:00:00.000Z" }],
  ] as const) {
    const badRecordFile = path.join(tmpDir, `corrupted-rec-${caseName}.json`);
    fs.writeFileSync(
      badRecordFile,
      JSON.stringify({ schemaVersion: 1, tokens: { "tok-bad": mutated } }),
      "utf8",
    );
    const badRecordStore = new FileScopedApprovalTokenStore(badRecordFile);
    await assert.rejects(
      () => badRecordStore.getToken("tok-bad"),
      /approval_token_store_corrupted/,
      `损坏单条令牌记录(${caseName})必须 fail-closed`,
    );
  }
  // putToken 前置校验拒绝脏令牌入库
  await assert.rejects(
    () => afterCrashRestartStore.putToken(makeValidToken({ tokenId: "tok-dirty-sha", commitSha: "1234567" })),
    /approval_token_store_corrupted:invalid_commit_sha/,
  );

  // 6. 容量上限与安全淘汰：淘汰超宽限期已消费旧条目，绝不淘汰 pending_reconcile / 未过期条目，满载拒写
  const cappedFile = path.join(tmpDir, "capped-tokens.json");
  const cappedStore = new FileScopedApprovalTokenStore(cappedFile, {
    maxEntries: 2,
    retentionGraceMs: 1_000,
  });
  await cappedStore.putToken(
    makeValidToken({
      tokenId: "tok-old-consumed",
      status: "consumed",
      consumedAt: "2020-01-01T00:00:00.000Z",
      expiresAt: "2020-01-01T00:00:01.000Z",
    }),
  );
  await cappedStore.putToken(
    makeValidToken({
      tokenId: "tok-old-pending",
      status: "pending_reconcile",
      expiresAt: "2020-01-01T00:00:01.000Z",
    }),
  );
  // 写入第 3 条应自动淘汰 tok-old-consumed，同时完整保留 tok-old-pending
  await cappedStore.putToken(makeValidToken({ tokenId: "tok-fresh-active" }));
  assert.equal(await cappedStore.getToken("tok-old-consumed"), null);
  assert.equal((await cappedStore.getToken("tok-old-pending"))?.status, "pending_reconcile");
  // 当前 2 条均不可淘汰（pending_reconcile + active），写入第 3 条必须拒绝防无限膨胀
  await assert.rejects(
    () => cappedStore.putToken(makeValidToken({ tokenId: "tok-overflow" })),
    /approval_token_store_capacity_exceeded/,
  );
});

test("跨进程并发互斥：多独立 Node 子进程同时抢消费同一 tokenId 仅 1 进程成功", async (t) => {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "rcodex-gate-multiproc-"));
  t.after(() => fs.rmSync(tmpDir, { recursive: true, force: true }));
  const storeFile = path.join(tmpDir, "multiproc-tokens.json");
  const modulePath = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../test-support/botgroup-delivery-gates.test.ts");

  const token = makeValidToken({ tokenId: "tok-multiproc-1" });
  const request = makeValidRequest();
  const store = new FileScopedApprovalTokenStore(storeFile);
  await store.putToken(token);

  const workerScript = `
    import { FileScopedApprovalTokenStore, consumeScopedApprovalTokenAtomic } from ${JSON.stringify(modulePath)};
    const store = new FileScopedApprovalTokenStore(process.env.TEST_STORE_FILE);
    const req = JSON.parse(process.env.TEST_REQ_JSON);
    const res = await consumeScopedApprovalTokenAtomic(store, process.env.TEST_TOKEN_ID, req, {
      execute: async () => {
        await new Promise((r) => setTimeout(r, 30));
        return "won-" + process.pid;
      },
    });
    process.stdout.write(JSON.stringify({ acquired: res.acquired, code: res.result.code, httpStatus: res.result.httpStatus, status: res.token?.status }));
  `;

  const runChild = () =>
    new Promise<{ acquired: boolean; code: string | null; httpStatus: number | null; status: string | null }>(
      (resolve, reject) => {
        const child = spawn(
          process.execPath,
          ["--import", "tsx", "--input-type=module", "-e", workerScript],
          {
            cwd: path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../.."),
            env: {
              ...process.env,
              TEST_STORE_FILE: storeFile,
              TEST_TOKEN_ID: token.tokenId,
              TEST_REQ_JSON: JSON.stringify(request),
            },
            stdio: ["ignore", "pipe", "pipe"],
          },
        );
        let stdout = "";
        let stderr = "";
        child.stdout.on("data", (chunk) => { stdout += chunk.toString(); });
        child.stderr.on("data", (chunk) => { stderr += chunk.toString(); });
        child.on("error", reject);
        child.on("close", (code) => {
          if (code !== 0) {
            reject(new Error(`child exited with ${code}: ${stderr}`));
            return;
          }
          try {
            resolve(JSON.parse(stdout));
          } catch (err) {
            reject(new Error(`invalid child output (${stdout}): ${String(err)} ${stderr}`));
          }
        });
      },
    );

  // 同时拉起 4 个独立进程竞争同一持久化令牌文件
  const results = await Promise.all([runChild(), runChild(), runChild(), runChild()]);
  const winners = results.filter((r) => r.acquired);
  const losers = results.filter((r) => !r.acquired);
  assert.equal(winners.length, 1, `应有且仅有 1 个进程抢消费成功，实际: ${JSON.stringify(results)}`);
  assert.equal(winners[0]!.status, "consumed");
  assert.equal(losers.length, 3);
  for (const loser of losers) {
    assert.equal(loser.code, "approval_expired");
    assert.equal(loser.httpStatus, 409);
  }
});

test("并发回收陈旧锁竞争测试：4 个独立进程同时触发死 PID 陈旧锁回收，绝不误删新锁且仅 1 次消费成功", async (t) => {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "rcodex-gate-stale-reclaim-"));
  t.after(() => fs.rmSync(tmpDir, { recursive: true, force: true }));
  const storeFile = path.join(tmpDir, "stale-reclaim-tokens.json");
  const lockFile = `${storeFile}.lock`;
  const modulePath = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../test-support/botgroup-delivery-gates.test.ts");

  const token = makeValidToken({ tokenId: "tok-stale-race-1" });
  const request = makeValidRequest();
  const store = new FileScopedApprovalTokenStore(storeFile, { staleLockMs: 1_000 });
  await store.putToken(token);

  // 预先制造一个由已退出进程（死 PID）遗留且 mtime 远超 staleLockMs 的陈旧主锁文件
  fs.writeFileSync(
    lockFile,
    JSON.stringify({ pid: 999_999_999, owner: "999999999:dead-owner", acquiredAt: Date.now() - 60_000 }),
    "utf8",
  );
  const past = new Date(Date.now() - 60_000);
  fs.utimesSync(lockFile, past, past);

  const workerScript = `
    import { FileScopedApprovalTokenStore, consumeScopedApprovalTokenAtomic } from ${JSON.stringify(modulePath)};
    const store = new FileScopedApprovalTokenStore(process.env.TEST_STORE_FILE, { staleLockMs: 1000, lockTimeoutMs: 5000 });
    const req = JSON.parse(process.env.TEST_REQ_JSON);
    const res = await consumeScopedApprovalTokenAtomic(store, process.env.TEST_TOKEN_ID, req, {
      execute: async () => {
        await new Promise((r) => setTimeout(r, 40));
        return "reclaimed-and-won-" + process.pid;
      },
    });
    process.stdout.write(JSON.stringify({ acquired: res.acquired, code: res.result.code, httpStatus: res.result.httpStatus, status: res.token?.status }));
  `;

  const runChild = () =>
    new Promise<{ acquired: boolean; code: string | null; httpStatus: number | null; status: string | null }>(
      (resolve, reject) => {
        const child = spawn(
          process.execPath,
          ["--import", "tsx", "--input-type=module", "-e", workerScript],
          {
            cwd: path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../.."),
            env: {
              ...process.env,
              TEST_STORE_FILE: storeFile,
              TEST_TOKEN_ID: token.tokenId,
              TEST_REQ_JSON: JSON.stringify(request),
            },
            stdio: ["ignore", "pipe", "pipe"],
          },
        );
        let stdout = "";
        let stderr = "";
        child.stdout.on("data", (chunk) => { stdout += chunk.toString(); });
        child.stderr.on("data", (chunk) => { stderr += chunk.toString(); });
        child.on("error", reject);
        child.on("close", (code) => {
          if (code !== 0) {
            reject(new Error(`child exited with ${code}: ${stderr}`));
            return;
          }
          resolve(JSON.parse(stdout));
        });
      },
    );

  const results = await Promise.all([runChild(), runChild(), runChild(), runChild()]);
  const winners = results.filter((r) => r.acquired);
  const losers = results.filter((r) => !r.acquired);
  assert.equal(winners.length, 1, `并发回收陈旧锁时应仅 1 进程成功，实际: ${JSON.stringify(results)}`);
  assert.equal(winners[0]!.status, "consumed");
  assert.equal(losers.length, 3);
  for (const loser of losers) {
    assert.equal(loser.code, "approval_expired");
    assert.equal(loser.httpStatus, 409);
  }
  assert.equal(fs.existsSync(lockFile), false, "全部进程结束后不应残留主锁文件");
  assert.equal(fs.existsSync(`${lockFile}.reclaim`), false, "全部进程结束后不应残留回收锁文件");
});

test("主锁与回收锁同时残留并发竞争：遇陈旧 .reclaim 锁 fail-closed 拒放且不移走活锁，执行严格至多一次", async (t) => {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "rcodex-gate-reclaim-residual-"));
  t.after(() => fs.rmSync(tmpDir, { recursive: true, force: true }));
  const storeFile = path.join(tmpDir, "reclaim-residual-tokens.json");
  const lockFile = `${storeFile}.lock`;
  const reclaimFile = `${lockFile}.reclaim`;
  const modulePath = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../test-support/botgroup-delivery-gates.test.ts");

  const token = makeValidToken({ tokenId: "tok-reclaim-residual-1" });
  const request = makeValidRequest();
  const store = new FileScopedApprovalTokenStore(storeFile, { staleLockMs: 1_000, lockTimeoutMs: 1_500 });
  await store.putToken(token);

  const past = new Date(Date.now() - 60_000);
  // 场景 A：主锁（死 PID）与陈旧回收锁（死 PID）同时残留 -> 多进程并发竞争一律 fail-closed 拒放，不自动删除 .reclaim，执行次数 = 0
  fs.writeFileSync(
    lockFile,
    JSON.stringify({ pid: 999_999_998, owner: "999999998:dead-main", acquiredAt: Date.now() - 60_000 }),
    "utf8",
  );
  fs.utimesSync(lockFile, past, past);
  fs.writeFileSync(
    reclaimFile,
    JSON.stringify({ pid: 999_999_997, owner: "999999997:dead-reclaim", acquiredAt: Date.now() - 60_000 }),
    "utf8",
  );
  fs.utimesSync(reclaimFile, past, past);

  const workerScript = `
    import { FileScopedApprovalTokenStore, consumeScopedApprovalTokenAtomic } from ${JSON.stringify(modulePath)};
    const store = new FileScopedApprovalTokenStore(process.env.TEST_STORE_FILE, {
      staleLockMs: 1000,
      lockTimeoutMs: Number(process.env.TEST_LOCK_TIMEOUT_MS || "1200"),
    });
    const req = JSON.parse(process.env.TEST_REQ_JSON);
    let executed = 0;
    try {
      const res = await consumeScopedApprovalTokenAtomic(store, process.env.TEST_TOKEN_ID, req, {
        execute: async () => {
          executed += 1;
          await new Promise((r) => setTimeout(r, 30));
          return "ok";
        },
      });
      process.stdout.write(JSON.stringify({ ok: true, acquired: res.acquired, executed, code: res.result.code, httpStatus: res.result.httpStatus }));
    } catch (error) {
      process.stdout.write(JSON.stringify({ ok: false, acquired: false, executed, error: error instanceof Error ? error.message : String(error) }));
    }
  `;

  const runChild = (lockTimeoutMs = 1_200) =>
    new Promise<{ ok: boolean; acquired: boolean; executed: number; error?: string; code?: string | null; httpStatus?: number | null }>(
      (resolve, reject) => {
        const child = spawn(
          process.execPath,
          ["--import", "tsx", "--input-type=module", "-e", workerScript],
          {
            cwd: path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../.."),
            env: {
              ...process.env,
              TEST_STORE_FILE: storeFile,
              TEST_TOKEN_ID: token.tokenId,
              TEST_REQ_JSON: JSON.stringify(request),
              TEST_LOCK_TIMEOUT_MS: String(lockTimeoutMs),
            },
            stdio: ["ignore", "pipe", "pipe"],
          },
        );
        let stdout = "";
        let stderr = "";
        child.stdout.on("data", (chunk) => { stdout += chunk.toString(); });
        child.stderr.on("data", (chunk) => { stderr += chunk.toString(); });
        child.on("error", reject);
        child.on("close", (code) => {
          if (code !== 0) {
            reject(new Error(`child exited with ${code}: ${stderr}`));
            return;
          }
          resolve(JSON.parse(stdout));
        });
      },
    );

  const staleBothResults = await Promise.all([runChild(), runChild(), runChild()]);
  for (const r of staleBothResults) {
    assert.equal(r.ok, false);
    assert.equal(r.acquired, false);
    assert.equal(r.executed, 0);
    assert.match(r.error ?? "", /approval_token_store_stale_reclaim_lock/);
  }
  assert.equal(fs.existsSync(reclaimFile), true, "严禁自动移除陈旧残留 .reclaim 锁");

  // 场景 B：主锁陈旧 + 存活进程正持有 .reclaim 活锁 -> 即使 mtime 较旧也绝不移走活锁，活锁释放后并发竞争严格至多 1 次执行
  const liveOwner = `${process.pid}:live-reclaim-holder`;
  fs.writeFileSync(
    reclaimFile,
    JSON.stringify({ pid: process.pid, owner: liveOwner, acquiredAt: Date.now() - 60_000 }),
    "utf8",
  );
  fs.utimesSync(reclaimFile, past, past);
  const liveInoBefore = fs.statSync(reclaimFile).ino;

  // 短超时竞争期间活锁纹丝不动，且不会误执行
  const blockedByLiveResults = await Promise.all([runChild(250), runChild(250)]);
  for (const r of blockedByLiveResults) {
    assert.equal(r.ok, false);
    assert.equal(r.executed, 0);
    assert.match(r.error ?? "", /approval_token_store_lock_timeout/);
  }
  assert.equal(fs.existsSync(reclaimFile), true, "存活进程持有的 .reclaim 活锁绝不可被移走");
  assert.equal(fs.statSync(reclaimFile).ino, liveInoBefore);
  assert.equal(JSON.parse(fs.readFileSync(reclaimFile, "utf8")).owner, liveOwner);

  // 活回收锁正常释放后，3 个进程同时竞争剩余陈旧主锁：安全回收且严格仅 1 次执行成功
  fs.unlinkSync(reclaimFile);
  const afterReleaseResults = await Promise.all([runChild(4_000), runChild(4_000), runChild(4_000)]);
  const totalExecuted = afterReleaseResults.reduce((acc, r) => acc + r.executed, 0);
  const winners = afterReleaseResults.filter((r) => r.acquired);
  const losers = afterReleaseResults.filter((r) => !r.acquired);
  assert.equal(totalExecuted, 1, `执行次数必须严格至多一次，实际: ${JSON.stringify(afterReleaseResults)}`);
  assert.equal(winners.length, 1);
  assert.equal(losers.length, 2);
  for (const loser of losers) {
    assert.equal(loser.ok, true);
    assert.equal(loser.code, "approval_expired");
    assert.equal(loser.httpStatus, 409);
  }
});
