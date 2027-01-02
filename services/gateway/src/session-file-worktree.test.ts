import { resolveLinkedFileWorkspace, resolveSessionFileWorkspace } from "./session-file-worktree.js";
import assert from "node:assert/strict";
import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { execFileSync } from "node:child_process";
import test from "node:test";
import type { RemoteSession } from "./session.js";
import { listSessionWorkspaceDirectory, readSessionTextFile, resolveSessionDownloadFile, resolveSessionFileLink } from "./session-file-access.js";
import { resolveSessionImageFile } from "./session-image.js";
import { workspaceGitEnvironment } from "./workspace-git-command.js";

async function fixture(t: test.TestContext) {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), "rcodex-file-worktree-"));
  t.after(() => fs.rm(root, { recursive: true, force: true }));
  const main = path.join(root, "main");
  const worktree = path.join(root, "review 空格");
  await fs.mkdir(main);
  const git = (cwd: string, ...args: string[]) => execFileSync("git", ["-c", "commit.gpgSign=false", ...args],
    { cwd, env: workspaceGitEnvironment(), stdio: "pipe" });
  git(main, "init", "-b", "main");
  git(main, "-c", "user.name=Test", "-c", "user.email=test@example.invalid", "commit", "--allow-empty", "-m", "初始");
  git(main, "worktree", "add", "-b", "review", worktree);
  await fs.mkdir(path.join(worktree, "docs"));
  await fs.writeFile(path.join(worktree, "docs/报告 1.md"), "# 审计\n\n![对照](../a.png)\n");
  await fs.writeFile(path.join(worktree, "a.png"), Buffer.from([1, 2, 3]));
  await fs.writeFile(path.join(main, "a.png"), Buffer.from([9]));
  const session = { id: "session-1", workspacePath: main, sessionType: "development" } as RemoteSession;
  return { root, main, worktree, session, git, allowedFilesystemRoots: [root] };
}

test("真实登记 worktree 的链接、目录、文本、图片和下载使用同一作用域", async (t) => {
  const f = await fixture(t);
  const file = await resolveSessionFileLink({ ...f, href: `${f.worktree}/docs/报告%201.md:2` });
  assert.equal(file.relativePath, "docs/报告 1.md");
  assert.equal(file.line, 2);
  assert.equal(file.worktreePath, f.worktree);
  const scoped = { ...f, worktreePath: file.worktreePath };
  assert.match((await readSessionTextFile({ ...scoped, relativePath: file.relativePath })).content, /# 审计/);
  assert.ok((await listSessionWorkspaceDirectory({ ...scoped, relativePath: "" })).entries.some((x) => x.name === "docs"));
  assert.equal((await resolveSessionDownloadFile({ ...scoped, relativePath: "a.png" })).size, 3);
  assert.equal((await resolveSessionImageFile({ ...scoped, relativePath: "a.png" })).size, 3);
  assert.equal((await resolveSessionFileLink({ ...scoped, href: "docs/报告%201.md" })).worktreePath, f.worktree);
  assert.equal((await resolveSessionFileLink({ ...scoped, href: `${f.main}/a.png` })).worktreePath, undefined);
});

test("拒绝其他仓库、白名单外 worktree 及子目录会话扩大到仓库根", async (t) => {
  const f = await fixture(t);
  const other = path.join(f.root, "other");
  await fs.mkdir(other);
  f.git(other, "init");
  await fs.writeFile(path.join(other, "a.png"), "other");
  const external = await resolveSessionFileLink({ ...f, href: `${other}/a.png` });
  assert.equal(external.scope, "external");
  assert.equal(external.readonly, true);
  assert.equal(external.worktreePath, f.root);
  await assert.rejects(() => resolveLinkedFileWorkspace({ ...f, absolutePath: `${other}/a.png` }), /session_file_path_escape/);
  await assert.rejects(() => resolveLinkedFileWorkspace({ ...f, absolutePath: `${f.worktree}/a.png`, allowedFilesystemRoots: [f.main] }), /workspace_not_allowed|session_file_path_escape/);
  await assert.rejects(() => resolveSessionFileWorkspace({ ...f, worktreePath: other }), /session_file_path_escape/);
  await assert.rejects(() => readSessionTextFile({ ...f, allowedFilesystemRoots: [f.main], worktreePath: other, relativePath: "a.png" }), /session_file_path_escape/);
  await fs.mkdir(path.join(f.main, "nested"));
  await assert.rejects(() => resolveLinkedFileWorkspace({ ...f, session: { ...f.session, workspacePath: path.join(f.main, "nested") }, absolutePath: `${f.main}/a.png` }), /session_file_path_escape/);
});

test("后续请求重新核验 worktree 登记，不能伪造 .git 指针或复用过期授权", async (t) => {
  const f = await fixture(t);
  const forged = path.join(f.root, "forged");
  await fs.mkdir(forged);
  await fs.copyFile(path.join(f.worktree, ".git"), path.join(forged, ".git"));
  await fs.writeFile(path.join(forged, "a.png"), "forged");
  await assert.rejects(() => resolveSessionFileLink({ ...f, href: `${forged}/a.png`, allowedFilesystemRoots: [f.main] }),
    { code: "session_external_root_not_allowed" });
  await assert.rejects(() => resolveLinkedFileWorkspace({ ...f, absolutePath: `${forged}/a.png` }), /session_file_path_escape/);
  await resolveSessionFileLink({ ...f, href: `${f.worktree}/a.png` });
  const gitDir = (await fs.readFile(path.join(f.worktree, ".git"), "utf8")).trim().slice(8);
  await fs.writeFile(path.join(gitDir, "gitdir"), `${forged}/.git\n`);
  await assert.rejects(() => resolveSessionFileWorkspace({ ...f, worktreePath: f.worktree }), /session_file_path_escape/);
});

test("worktree 内文件、目录符号链接与路径上探均被拒绝", async (t) => {
  const f = await fixture(t);
  await fs.symlink(path.join(f.main, "a.png"), path.join(f.worktree, "link.png"));
  await fs.symlink(f.main, path.join(f.worktree, "linked"));
  for (const relativePath of ["link.png", "linked/a.png", "../main/a.png", `${f.main}/a.png`]) {
    await assert.rejects(() => resolveSessionDownloadFile({ ...f, worktreePath: f.worktree, relativePath }), /invalid_document_path|session_file_symlink_not_allowed|session_file_path_escape/);
    await assert.rejects(() => resolveSessionImageFile({ ...f, worktreePath: f.worktree, relativePath }), /invalid_image_path|image_path_escape|invalid_document_path|session_file_symlink_not_allowed|session_file_path_escape/);
  }
});
