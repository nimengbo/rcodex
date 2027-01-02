import fs from "node:fs";
import path from "node:path";
import { execFileSync } from "node:child_process";

const dirs = [".rcodex/generated-images/", ".rcodex/attachments/"];
const names = [".antigravityignore", ".geminiignore"];

function readLocal(file: string) {
  const st = fs.lstatSync(file, { throwIfNoEntry: false });
  if (!st) return "";
  if (!st.isFile() || st.nlink !== 1 || st.size > 256 * 1024) throw new Error("unsafe_ignore");
  return fs.readFileSync(file, "utf8");
}

// 只接受仓库自身的 .git 或有双向登记的标准 linked worktree。
function gitDirectory(root: string) {
  const marker = path.join(root, ".git");
  const st = fs.lstatSync(marker, { throwIfNoEntry: false });
  if (!st) return;
  if (st.isDirectory()) return marker;
  const target = /^gitdir: (.+)$/.exec(readLocal(marker).trim())?.[1];
  if (!target) throw new Error("invalid_gitdir");
  const admin = path.resolve(root, target);
  const common = path.resolve(admin, "../..");
  if (path.basename(path.dirname(admin)) !== "worktrees" || fs.realpathSync(admin) !== admin ||
      path.resolve(admin, readLocal(path.join(admin, "gitdir")).trim()) !== marker ||
      path.resolve(admin, readLocal(path.join(admin, "commondir")).trim()) !== common)
    throw new Error("invalid_worktree");
  return common;
}

function appendRules(file: string, rules: string[], repo?: string) {
  const old = readLocal(file);
  const lines = new Set(old.split(/\r?\n/));
  const missing = rules.filter(rule => !lines.has(rule));
  if (!missing.length) return;
  // 已纳入版本控制（含本地删除）的配置归用户管理。
  if (repo && execFileSync("git", ["ls-files", "--cached", "--", path.basename(file)],
    { cwd: repo, timeout: 1000, maxBuffer: 4096, encoding: "utf8", stdio: ["ignore","pipe","ignore"] }).trim()) return;
  const fd = fs.openSync(file, fs.constants.O_WRONLY | fs.constants.O_CREAT | fs.constants.O_APPEND |
    (fs.constants.O_NOFOLLOW ?? 0), 0o600);
  try {
    fs.writeFileSync(fd, (old && !old.endsWith("\n") ? "\n" : "") + missing.join("\n") + "\n");
  } finally { fs.closeSync(fd); }
}

export function ensureImageWorkspaceIgnore(workspace: string) {
  try {
    const root = fs.realpathSync(workspace);
    const git = gitDirectory(root);
    if (git) {
      const info = path.join(git, "info");
      if (!fs.existsSync(info)) fs.mkdirSync(info);
      if (fs.realpathSync(info) !== info) throw new Error("unsafe_info");
      appendRules(path.join(info, "exclude"), [...dirs, ...names]);
    }
    for (const name of names) appendRules(path.join(root, name), dirs, git ? root : undefined);
  } catch (error) {
    console.warn("[图片隔离] 跳过不可写或不安全的配置", (error as NodeJS.ErrnoException).code);
  }
}
