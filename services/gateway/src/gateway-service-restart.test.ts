import { internalTree } from "./test-support/distribution.test.js";
import assert from "node:assert/strict";
import { execFile } from "node:child_process";
import {
  chmod,
  mkdir,
  mkdtemp,
  readFile,
  rm,
  stat,
  writeFile,
} from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";
import { promisify } from "node:util";

const execFileAsync = promisify(execFile);
const repositoryRoot = path.resolve(
  path.dirname(fileURLToPath(import.meta.url)),
  "..",
  "..",
  "..",
);
const gatewayServicePath = path.join(
  repositoryRoot,
  "scripts",
  "gateway_service.sh",
);

async function writeExecutable(filePath: string, source: string): Promise<void> {
  await writeFile(filePath, source, "utf8");
  await chmod(filePath, 0o755);
}

async function runSourcedGatewayService(
  source: string,
  env: Record<string, string> = {},
): Promise<{ stdout: string; stderr: string }> {
  const runtimeRoot = await mkdtemp(
    path.join(os.tmpdir(), "rcodex-gateway-service-test-"),
  );

  try {
    return await execFileAsync(
      "bash",
      [
        "-c",
        'script_path="$1"; test_source="$2"; set --; source "$script_path"; eval "$test_source"',
        "bash",
        gatewayServicePath,
        source,
      ],
      {
        env: {
          ...process.env,
          // source 脚本也会初始化运行文件，测试必须与正式 Gateway 状态完全隔离。
          HOME: runtimeRoot,
          RCODEX_GATEWAY_ENV: path.join(runtimeRoot, "gateway.env"),
          GATEWAY_PID_FILE: path.join(runtimeRoot, "gateway.pid"),
          GATEWAY_LOG_FILE: path.join(runtimeRoot, "gateway.log"),
          GATEWAY_RESTART_LOG_FILE: path.join(runtimeRoot, "restart.log"),
          GATEWAY_RESTART_LOCK_DIR: path.join(runtimeRoot, "restart.lock"),
          RCODEX_RESTART_STATUS_FILE: path.join(runtimeRoot, "restart.status"),
          CLAUDE_HOME: path.join(runtimeRoot, ".claude"),
          RCODEX_GATEWAY_SERVICE_LIBRARY_ONLY: "true",
          ...env,
        },
        // 假进程或状态替身出错时应尽快失败，不能让回归本身无限等待。
        timeout: 5_000,
      },
    );
  } finally {
    await rm(runtimeRoot, { recursive: true, force: true });
  }
}

if (internalTree) {
test("Gateway 运维脚本不再读取或传递外部 Codex 命令", async () => {
  const source = await readFile(gatewayServicePath, "utf8");

  assert.doesNotMatch(source, /\bCODEX_COMMAND\b/);
  assert.doesNotMatch(source, /command -v codex/);
});

test("重启脚本不保留活动会话诊断或排空配置", async () => {
  const source = await readFile(gatewayServicePath, "utf8");

  assert.doesNotMatch(
    source,
    /read_active_session_count|wait_for_sessions_to_drain/,
  );
  assert.doesNotMatch(
    source,
    /RESTART_DRAIN_TIMEOUT|DIAGNOSTICS_URL|GATEWAY_AUTH_TOKEN/,
  );
  assert.doesNotMatch(source, /failed:(busy|diagnostics)/);
  assert.match(source, /worker_cmd=\(\s+env\s+-u USERPROFILE/);
  assert.match(source, /setsid -f "\$\{worker_cmd\[@\]\}"/);
});

for (const scenario of [
  { name: "活动会话存在", probe: "printf '1\\n'" },
  { name: "没有活动会话", probe: "printf '0\\n'" },
  { name: "诊断接口失败", probe: "return 1" },
  { name: "诊断响应异常", probe: "printf 'invalid\\n'; return 1" },
]) {
  test(`${scenario.name}时 restart 不读取会话状态并同步等待最终结果`, async () => {
    const result = await runSourcedGatewayService(
      `
        read_active_session_count() {
          printf 'diagnostics-read\\n' >>"$GATEWAY_LOG_FILE"
          ${scenario.probe}
        }
        launch_restart_worker() {
          local ack_file="$1"
          pending_status_file="$2"
          printf 'accepted\\n' >"$ack_file"
        }
        sleep() { printf 'ok\\n' >"$pending_status_file"; }
        restart_gateway
        if [ -f "$GATEWAY_LOG_FILE" ]; then
          cat "$GATEWAY_LOG_FILE"
        fi
      `,
      { GATEWAY_AUTH_TOKEN: "" },
    );

    assert.match(result.stdout, /独立重启任务完成/);
    assert.doesNotMatch(result.stdout, /重启任务已排队|diagnostics-read/);
  });
}

async function runRestartWorkerScenario(
  overrides = "",
  lockAlreadyExists = false,
): Promise<{
  events: string[];
  status: string;
  ack: string;
  lockExists: boolean;
  exitCode: number;
}> {
  const tempRoot = await mkdtemp(path.join(os.tmpdir(), "rcodex-restart-worker-"));
  const eventsFile = path.join(tempRoot, "events.log");
  const statusFile = path.join(tempRoot, "status.txt");
  const ackFile = path.join(tempRoot, "ack.txt");
  const lockDir = path.join(tempRoot, "restart.lock");

  try {
    await writeFile(eventsFile, "", "utf8");
    if (lockAlreadyExists) await mkdir(lockDir);
    let exitCode = 0;
    try {
      await runSourcedGatewayService(
        `
          build_gateway() { printf 'build\\n' >>"$TEST_EVENTS_FILE"; }
          read_active_session_count() {
            printf 'diagnostics-read\\n' >>"$TEST_EVENTS_FILE"
            return 1
          }
          sleep() { :; }
          stop_gateway() { printf 'stop\\n' >>"$TEST_EVENTS_FILE"; }
          start_gateway() { printf 'start\\n' >>"$TEST_EVENTS_FILE"; }
          ${overrides}
          restart_gateway_worker
        `,
        {
          TEST_EVENTS_FILE: eventsFile,
          GATEWAY_RESTART_LOCK_DIR: lockDir,
          RCODEX_RESTART_STATUS_FILE: statusFile,
          RCODEX_RESTART_ACK_FILE: ackFile,
          GATEWAY_AUTH_TOKEN: "",
        },
      );
    } catch (error) {
      exitCode = (error as { code?: number }).code ?? 1;
    }

    const events = (await readFile(eventsFile, "utf8")).trim();
    const lockExists = await stat(lockDir).then(
      () => true,
      (error) => {
        if (error.code === "ENOENT") return false;
        throw error;
      },
    );
    return {
      events: events ? events.split("\n") : [],
      status: (await readFile(statusFile, "utf8")).trim(),
      ack: (await readFile(ackFile, "utf8")).trim(),
      lockExists,
      exitCode,
    };
  } finally {
    await rm(tempRoot, { recursive: true, force: true });
  }
}

test("worker 没有 Token 且诊断失败时仍在构建后直接切换", async () => {
  const result = await runRestartWorkerScenario();
  assert.deepEqual(result, {
    events: ["build", "stop", "start"],
    status: "ok",
    ack: "accepted",
    lockExists: false,
    exitCode: 0,
  });
});

test("worker 不等待活动会话，构建后直接切换并释放锁", async () => {
  const result = await runRestartWorkerScenario(`
    read_active_session_count() {
      printf 'diagnostics-read\\n' >>"$TEST_EVENTS_FILE"
      printf '99\\n'
    }
  `);
  assert.deepEqual(result.events, ["build", "stop", "start"]);
  assert.equal(result.status, "ok");
  assert.equal(result.exitCode, 0);
  assert.equal(result.lockExists, false);
});

test("构建失败不停止旧 Gateway 且写入失败结果并释放锁", async () => {
  const result = await runRestartWorkerScenario(`
    build_gateway() { printf 'build\\n' >>"$TEST_EVENTS_FILE"; return 7; }
  `);
  assert.deepEqual(result.events, ["build"]);
  assert.equal(result.status, "failed:build");
  assert.equal(result.exitCode, 1);
  assert.equal(result.lockExists, false);
});

test("重复重启被互斥锁拒绝，不构建且不移除其他 worker 的锁", async () => {
  const result = await runRestartWorkerScenario("", true);
  assert.deepEqual(result.events, []);
  assert.equal(result.ack, "failed:locked");
  assert.equal(result.status, "failed:locked");
  assert.equal(result.exitCode, 1);
  assert.equal(result.lockExists, true);
});

test("restart 不把 worker 的失败状态报告为重启成功", async () => {
  await assert.rejects(
    runSourcedGatewayService(`
      read_active_session_count() { printf '0\\n'; }
      launch_restart_worker() {
        printf 'accepted\\n' >"$1"
        printf 'failed:7\\n' >"$2"
      }
      restart_gateway
    `),
    (error: unknown) => {
      const failure = error as { code: number; stdout: string };
      assert.equal(failure.code, 1);
      assert.match(failure.stdout, /独立重启任务失败: failed:7/);
      return true;
    },
  );
});

test("完成超时即使旧 Gateway 健康也不报告重启成功", async () => {
  await assert.rejects(
    runSourcedGatewayService(`
      read_active_session_count() { printf '0\\n'; }
      launch_restart_worker() { printf 'accepted\\n' >"$1"; }
      sleep() { :; }
      is_running() { return 0; }
      wait_for_health_ready() { return 0; }
      restart_gateway
    `),
    (error: unknown) => {
      const failure = error as { code: number; stdout: string };
      assert.equal(failure.code, 1);
      assert.match(failure.stdout, /重启任务.*(超时|未完成)/);
      assert.doesNotMatch(failure.stdout, /Gateway 已可用|独立重启任务完成/);
      return true;
    },
  );
});

test("Gateway 超过旧 5 秒窗口后就绪仍判定启动成功", async () => {
  const tempRoot = await mkdtemp(path.join(os.tmpdir(), "rcodex-start-wait-"));
  const probeCountFile = path.join(tempRoot, "probe-count.txt");

  try {
    await writeFile(probeCountFile, "0\n", "utf8");
    const result = await runSourcedGatewayService(
      `
        find_port_pid() {
          local probe_count
          probe_count="$(cat "$TEST_PROBE_COUNT_FILE")"
          probe_count=$((probe_count + 1))
          printf '%s\\n' "$probe_count" >"$TEST_PROBE_COUNT_FILE"
          if [ "$probe_count" -ge 7 ]; then
            printf '4242\\n'
          fi
        }
        is_process_alive() { return 0; }
        is_health_ready_once() {
          [ "$(cat "$TEST_PROBE_COUNT_FILE")" -ge 8 ]
        }
        sleep() { :; }
        wait_for_started_gateway
        printf 'probes=%s\\n' "$(cat "$TEST_PROBE_COUNT_FILE")"
      `,
      { TEST_PROBE_COUNT_FILE: probeCountFile },
    );

    assert.match(result.stdout, /probes=8/);
  } finally {
    await rm(tempRoot, { recursive: true, force: true });
  }
});

test("Gateway 异常恢复再次启动失败时仍会释放重启锁", async () => {
  const tempRoot = await mkdtemp(
    path.join(os.tmpdir(), "rcodex-gateway-restart-"),
  );
  const fakeBin = path.join(tempRoot, "fake-bin");
  const gatewayDir = path.join(tempRoot, "services", "gateway");
  const configDir = path.join(tempRoot, ".rcodex", "gateway");
  const lockDir = path.join(tempRoot, "restart.lock");
  const statusFile = path.join(tempRoot, "restart.status");

  try {
    const consoleDir = path.join(tempRoot, "apps", "console");
    await mkdir(consoleDir, { recursive: true });
    await mkdir(path.join(gatewayDir, "dist", "console-v2"), { recursive: true });
    await writeFile(path.join(gatewayDir, "dist", "console-v2", "index.html"), "<html></html>");
    await writeFile(path.join(consoleDir, "package.json"), "{}\n");
    await mkdir(fakeBin, { recursive: true });
    await mkdir(path.join(gatewayDir, "node_modules"), { recursive: true });
    await mkdir(configDir, { recursive: true });
    await writeFile(path.join(gatewayDir, "package.json"), "{}\n", "utf8");
    await writeFile(
      path.join(gatewayDir, "package-lock.json"),
      "{}\n",
      "utf8",
    );
    await writeFile(
      path.join(gatewayDir, "node_modules", ".package-lock.json"),
      "{}\n",
      "utf8",
    );
    await writeFile(
      path.join(configDir, "gateway.env"),
      "GATEWAY_AUTH_TOKEN=test-token\n",
      "utf8",
    );

    await writeExecutable(path.join(fakeBin, "pnpm"), "#!/bin/sh\nexit 0\n");
    await writeExecutable(path.join(fakeBin, "npm"), "#!/bin/sh\nexit 0\n");
    await writeExecutable(path.join(fakeBin, "node"), "#!/bin/sh\nexit 0\n");
    await writeExecutable(path.join(fakeBin, "setsid"), "#!/bin/sh\nexit 0\n");
    await writeExecutable(path.join(fakeBin, "ss"), "#!/bin/sh\nexit 0\n");
    // 恢复分支也不得扫描或终止测试环境之外的真实 app-server。
    await writeExecutable(path.join(fakeBin, "ps"), "#!/bin/sh\nexit 0\n");
    await writeExecutable(path.join(fakeBin, "sleep"), "#!/bin/sh\nexit 0\n");

    let exitCode = 0;
    let failureOutput = "";
    try {
      await execFileAsync("bash", [gatewayServicePath, "restart-worker"], {
        env: {
          ...process.env,
          HOME: tempRoot,
          PATH: `${fakeBin}:${process.env.PATH ?? "/usr/bin:/bin"}`,
          RCODEX_ROOT_DIR: tempRoot,
          RCODEX_GATEWAY_ENV: path.join(configDir, "gateway.env"),
          GATEWAY_PID_FILE: path.join(tempRoot, "gateway.pid"),
          GATEWAY_LOG_FILE: path.join(tempRoot, "gateway.log"),
          GATEWAY_RESTART_LOG_FILE: path.join(tempRoot, "restart.log"),
          GATEWAY_RESTART_LOCK_DIR: lockDir,
          RCODEX_RESTART_STATUS_FILE: statusFile,
          RCODEX_GATEWAY_SERVICE_LIBRARY_ONLY: "false",
          GATEWAY_PORT: "18787",
          CODEX_APP_SERVER_PORT: "18899",
        },
        timeout: 5_000,
      });
    } catch (error) {
      exitCode = (error as { code?: number }).code ?? 1;
      failureOutput = (error as { stdout?: string }).stdout ?? "";
    }

    await assert.rejects(() => stat(lockDir), { code: "ENOENT" });
    assert.match(await readFile(statusFile, "utf8"), /^failed:/);
    assert.notEqual(exitCode, 0);
    assert.match(failureOutput, /尝试恢复启动网关/);
    assert.match(failureOutput, /恢复启动失败/);
  } finally {
    await rm(tempRoot, { recursive: true, force: true });
  }
});
} else {
  test("公开快照隔离内网运维入口与 Relay", async () => {
    for (const file of [gatewayServicePath, path.join(repositoryRoot, "services/relay")]) {
      await assert.rejects(stat(file), { code: "ENOENT" });
    }
  });
}
