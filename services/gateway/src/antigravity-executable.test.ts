import { invalidateCliDiscoveryCache } from "./cli-discovery.js";
import assert from "node:assert/strict";
import { mkdir, mkdtemp, realpath, rm, symlink, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import { createAntigravityProfile } from "./acp/profiles/antigravity-profile.js";
import { AntigravityRuntimeClient } from "./antigravity-runtime-client.js";
import { findAntigravityExecutable } from "./antigravity-runtime-installer.js";

test("PATH 无 agy 时，ACP 与检测共用默认安装位置，并能探测账号和模型", { skip: process.platform === "win32" }, async (t) => {
  const home = await realpath(await mkdtemp(path.join(os.tmpdir(), "agy service ")));
  const saved = process.env;
  process.env = { ...saved, HOME: home, PATH: path.join(home, "bin") };
  delete process.env.RCODEX_ANTIGRAVITY_COMMAND;
  const runtime = new AntigravityRuntimeClient({ cwd: home });
  t.after(async () => {
    try { await runtime.shutdown(); } finally {
      process.env = saved;
      await rm(home, { recursive: true, force: true });
    }
  });
  const profile = createAntigravityProfile();
  assert.equal(profile.resolveCommand(), "agy");
  await mkdir(process.env.PATH!);
  await symlink(process.execPath, path.join(home, "bin", "node"));
  const installDir = path.join(home, ".local", "bin");
  await mkdir(installDir, { recursive: true });
  const executable = path.join(installDir, "agy");
  const fixture = new URL("../test-fixtures/antigravity-acp.mjs", import.meta.url).href;
  await writeFile(executable, `#!/usr/bin/env node\nprocess.argv.push("models");\nimport(${JSON.stringify(fixture)});\n`, { mode: 0o755 });
  invalidateCliDiscoveryCache();
  assert.equal(findAntigravityExecutable()?.executable, executable);
  assert.equal(profile.resolveCommand(), executable);
  assert.equal((await runtime.probeAuthStatus()).loggedIn, true);
  const models = await runtime.discoverModels(AbortSignal.timeout(5000));
  assert.deepEqual(models.map(model => model.id), ["model-a", "model-b"]);
  process.env.RCODEX_ANTIGRAVITY_COMMAND = process.execPath;
  assert.equal(profile.resolveCommand(), process.execPath);
  assert.equal(profile.resolveCommand("/override/agy"), "/override/agy");
});
