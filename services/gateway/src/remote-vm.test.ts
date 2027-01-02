import test from 'node:test';
import assert from 'node:assert/strict';
import { execFile, spawnSync } from 'node:child_process';
import fs from 'node:fs/promises';
import net from 'node:net';
import os from 'node:os';
import path from 'node:path';
import { PassThrough } from 'node:stream';
import { promisify } from 'node:util';
import { serveStdio } from './vm/guest-stdio.js';
import { GuestBrowserDriver, resolveGuestBrowserBinary } from './vm/guest-browser-driver.js';
import { probeRemoteVmHost } from './vm/ssh-vm-agent-transport.js';
import { RemoteVmRuntime, FixedRemoteVmLeaseProvider } from './vm/remote-vm-runtime.js';
import { ComputerUseSession } from './computer-use/computer-use-session.js';
import { readComputerUseConfig } from './computer-use/computer-use-config.js';

const runtime = () => new RemoteVmRuntime({ provider: new FixedRemoteVmLeaseProvider('rcodex-chrome'),
  agent: { host: 'localhost', port: 22, user: 'browser', identityFile: '', knownHostsFile: '' } });
test('远程任务并发互斥，释放后不复用旧通道', async () => {
  const r = runtime(), input = { ownerId: 'user-one' };
  const first = r.create(input);
  await assert.rejects(r.create(input), { code: 'COMPUTER_USE_BUSY' });
  const { id } = await first;
  const agent = r.agent(id, 'session-one');
  await r.destroy(id);
  await assert.rejects(agent.health(new AbortController().signal));
  assert.equal(agent.disconnected.aborted, false);
  assert.equal((await r.create(input)).id, id);
  await r.shutdown();
});
test('远程任务接管交还后再次接管，空闲断链立即撤权', async () => {
  const r = runtime(), ownerId = 'user-one', sessionId = 'session-one';
  const { id } = await r.create({ ownerId });
  const loss = new AbortController();
  const session = new ComputerUseSession({ ownerId, sessionId, gatewaySessionId: 'gateway-one', vmId: id,
    runtime: r, display: { width: 1280, height: 900 }, onCleanupFailure: () => assert.fail(),
    executor: { disconnected: loss.signal, health: async () => true, execute: async () => {},
      screenshot: async () => ({ type: 'screen-frame', sessionId, format: 'jpeg', width: 1280, height: 900, seq: 1, dataBase64: '/9j/2Q==' }) } });
  await session.start();
  const lease = await session.takeover(ownerId);
  await session.release(ownerId, lease.leaseId);
  assert.equal(session.snapshot().control, 'agent');
  const next = await session.takeover(ownerId);
  loss.abort();
  assert.equal(session.snapshot().control, 'none');
  assert.equal(session.snapshot().status, 'failed');
  await assert.rejects(session.release(ownerId, next.leaseId));
  await session.finish();
});
test('stdio 拆包及合包、健康响应和 EOF 回收', async () => {
  const common = { version: 1, sessionId: 'session-one', token: 'a'.repeat(43) };
  const bind = JSON.stringify({ ...common, type: 'bind', initialUrl: 'https://example.org/', expiresAt: Date.now()+10000 });
  const health = JSON.stringify({ ...common, operation: 'health', seq: 1 });
  const input = new PassThrough();
  const output = new PassThrough();
  let stopped = false;
  const serving = serveStdio(input, output, {
    initialize: async url => assert.equal(url, 'https://example.org/'), health: async () => true,
    execute: async () => assert.fail(), stop: async () => { stopped = true; } });
  const reply = new Promise<string>(resolve => output.once('data', chunk => resolve(chunk.toString())));
  input.write(bind.slice(0, 3));
  input.write(bind.slice(3) + '\n' + health + '\n');
  assert.equal(JSON.parse(await reply).result.transport, 'ssh-stdio');
  input.end();
  await serving;
  assert.ok(stopped);
});

test('stdio 输入断链后立即停止并禁止写回孤儿响应帧', async () => {
  const common = { version: 1, sessionId: 'session-one', token: 'a'.repeat(43) };
  const bind = JSON.stringify({ ...common, type: 'bind', initialUrl: 'https://example.org/', expiresAt: Date.now() + 10000 });
  const shot = JSON.stringify({ ...common, operation: 'action', seq: 1, action: { type: 'screenshot' } });
  const input = new PassThrough();
  const output = new PassThrough();
  let stopCalls = 0;
  let execStarted!: () => void;
  let resolveExec!: (value: unknown) => void;
  const started = new Promise<void>(r => { execStarted = r; });

  const serving = serveStdio(input, output, {
    initialize: async () => {},
    health: async () => true,
    execute: async () => {
      execStarted();
      return await new Promise(r => { resolveExec = r; });
    },
    stop: async () => { stopCalls++; },
  });

  input.write(bind + '\n' + shot + '\n');
  await started;
  // 模拟上游断链（如 host-bridge 退出），在途 execute 尚未返回前立即停止且不得写出孤儿帧
  input.end();
  await new Promise(r => setTimeout(r, 15));
  assert.equal(stopCalls, 1);

  resolveExec({ format: 'jpeg', width: 1280, height: 900, dataBase64: 'YWJj' });
  await serving;
  assert.equal(output.read(), null);
});

test('GuestBrowserDriver 的 wait 在 stop 时立即中止不阻塞', async () => {
  const driver = new GuestBrowserDriver();
  const startedAt = Date.now();
  const waiting = driver.execute({ type: 'wait', milliseconds: 10000 });
  await driver.stop();
  await assert.rejects(waiting, { code: 'COMPUTER_USE_VM_FAILED' });
  assert.ok(Date.now() - startedAt < 1000);
});
test('远程开关和硬上限', () => {
  const env = { COMPUTER_USE_REMOTE_ENABLED: 'true', COMPUTER_USE_TASK_TIMEOUT_MS: '3600000', COMPUTER_USE_MAX_CONCURRENT: '2' };
  assert.equal(readComputerUseConfig(env).remote, undefined);
  const { limits } = readComputerUseConfig({ ...env, COMPUTER_USE_ENABLED: 'true' });
  assert.equal(limits.maxConcurrent, 1);
  assert.equal(limits.taskTimeoutMs, 3600000);
});

test('FixedRemoteVmLeaseProvider 带短缓存与并发去重探活', async () => {
  let now = 1_000_000;
  let calls = 0;
  let healthy = false;
  let releaseProbe!: () => void;
  let probeStarted!: () => void;
  const started = new Promise<void>(r => { probeStarted = r; });
  const provider = new FixedRemoteVmLeaseProvider(
    'rcodex-chrome',
    async () => {
      calls++;
      if (calls === 1) {
        probeStarted();
        await new Promise<void>(r => { releaseProbe = r; });
      }
      if (calls === 3) throw new Error('ssh_boom');
      return healthy;
    },
    { cacheTtlMs: 12_000, now: () => now },
  );

  // 并发探测去重，且首次失败返回 host-unavailable 并进入缓存窗口
  const p1 = provider.capabilities();
  const p2 = provider.capabilities();
  await started;
  assert.equal(calls, 1);
  releaseProbe();
  assert.deepEqual(await p1, { available: false, reason: 'host-unavailable', vnc: false, persistentProfile: false });
  assert.deepEqual(await p2, { available: false, reason: 'host-unavailable', vnc: false, persistentProfile: false });

  // 缓存窗口内不重复触发探活
  now += 5_000;
  healthy = true;
  assert.deepEqual(await provider.capabilities(), { available: false, reason: 'host-unavailable', vnc: false, persistentProfile: false });
  assert.equal(calls, 1);

  // TTL 过期后重新探活并恢复可用
  now += 8_000;
  assert.deepEqual(await provider.capabilities(), { available: true, vnc: false, persistentProfile: false });
  assert.equal(calls, 2);

  // 探活抛错降级为 host-unavailable 而不崩溃
  now += 13_000;
  assert.deepEqual(await provider.capabilities(), { available: false, reason: 'host-unavailable', vnc: false, persistentProfile: false });
  assert.equal(calls, 3);
});

test('resolveGuestBrowserBinary 在受控枚举内兼容 Chrome 与 Chromium', async () => {
  assert.equal(
    await resolveGuestBrowserBinary(undefined, async p => p === '/usr/bin/google-chrome-stable'),
    '/usr/bin/google-chrome-stable',
  );
  assert.equal(
    await resolveGuestBrowserBinary(undefined, async p => p === '/usr/bin/chromium'),
    '/usr/bin/chromium',
  );
  assert.equal(
    await resolveGuestBrowserBinary('/usr/bin/chromium', async p => p === '/usr/bin/google-chrome-stable'),
    '/usr/bin/google-chrome-stable',
  );
  await assert.rejects(
    resolveGuestBrowserBinary(undefined, async () => false),
    { code: 'COMPUTER_USE_VM_FAILED' },
  );
});

test('host-bridge 拒绝未授权命令并在缺失 key 文件时探活安全降级', async () => {
  const hostBridge = path.resolve(import.meta.dirname, '..', 'scripts', 'chrome-vm', 'host-bridge');
  const denied = spawnSync('/bin/sh', [hostBridge], {
    env: { PATH: process.env.PATH ?? '/usr/bin:/bin', SSH_ORIGINAL_COMMAND: 'id' },
    encoding: 'utf8',
  });
  assert.equal(denied.status, 126);

  assert.equal(
    await probeRemoteVmHost({
      host: '127.0.0.1',
      user: 'rcodex',
      port: 22,
      identityFile: '/nonexistent/id_ed25519',
      knownHostsFile: '/nonexistent/known_hosts',
    }),
    false,
  );
});

test('host-bridge --probe 返回完整能力字段且 --vnc 强制限制仅连回环端口', async () => {
  const hostBridge = path.resolve(import.meta.dirname, '..', 'scripts', 'chrome-vm', 'host-bridge');
  const tmpDir = await fs.mkdtemp(path.join(os.tmpdir(), 'rcodex-host-bridge-'));
  const sockPath = path.join(tmpDir, 'agent.sock');
  const execFileAsync = promisify(execFile);

  const unixServer = net.createServer();
  const vncServer = net.createServer();
  try {
    await new Promise<void>(r => unixServer.listen(sockPath, r));
    await new Promise<void>(r => vncServer.listen(0, '127.0.0.1', r));
    const vncPort = (vncServer.address() as { port: number }).port;

    const probeOk = await execFileAsync('/bin/sh', [hostBridge], {
      env: {
        PATH: process.env.PATH ?? '/usr/bin:/bin',
        SSH_ORIGINAL_COMMAND: '/usr/local/libexec/rcodex-vm-agent --probe',
        RCODEX_VM_AGENT_SOCK: sockPath,
        RCODEX_VM_VNC_HOST: '127.0.0.1',
        RCODEX_VM_VNC_PORT: String(vncPort),
      },
      encoding: 'utf8',
    });
    assert.deepEqual(JSON.parse(probeOk.stdout.trim()), {
      ok: true,
      vnc: true,
      persistentProfile: true,
    });

    await new Promise<void>(r => vncServer.close(() => r()));
    const probeNoVnc = await execFileAsync('/bin/sh', [hostBridge], {
      env: {
        PATH: process.env.PATH ?? '/usr/bin:/bin',
        SSH_ORIGINAL_COMMAND: '/usr/local/libexec/rcodex-vm-agent --probe',
        RCODEX_VM_AGENT_SOCK: sockPath,
        RCODEX_VM_VNC_HOST: '127.0.0.1',
        RCODEX_VM_VNC_PORT: String(vncPort),
      },
      encoding: 'utf8',
    });
    assert.deepEqual(JSON.parse(probeNoVnc.stdout.trim()), {
      ok: true,
      vnc: false,
      persistentProfile: true,
    });

    const nonLoopbackVnc = spawnSync('/bin/sh', [hostBridge], {
      env: {
        PATH: process.env.PATH ?? '/usr/bin:/bin',
        SSH_ORIGINAL_COMMAND: '/usr/local/libexec/rcodex-vm-agent --vnc',
        RCODEX_VM_VNC_HOST: '10.0.0.2',
      },
      encoding: 'utf8',
    });
    assert.equal(nonLoopbackVnc.status, 126);
  } finally {
    unixServer.close();
    await fs.rm(tmpDir, { recursive: true, force: true });
  }
});

test('RemoteVmRuntime 仅在远端探测支持 persistentProfile 时放行合法持久化空间并拒绝非法 ID', async () => {
  const agentOpts = { host: 'localhost', port: 22, user: 'browser', identityFile: '', knownHostsFile: '' };

  // 1. 远端支持 persistentProfile 时正常创建
  const supported = new RemoteVmRuntime({
    provider: new FixedRemoteVmLeaseProvider('rcodex-chrome', async () => ({
      available: true,
      vnc: true,
      persistentProfile: true,
    })),
    agent: agentOpts,
  });
  const vm = await supported.create({ ownerId: 'user-one', persistentBrowserSpaceId: 'bot-analyst-1' });
  assert.equal(vm.id, 'rcodex-chrome');
  assert.equal(vm.persistent, true);
  await supported.destroy(vm.id);

  // 2. 非法空间 ID（含非 bot- 前缀、过短、路径穿越与超长）抛 COMPUTER_USE_NOT_FOUND
  for (const invalidSpaceId of ['../escape', 'space-one', 'bot-a', '-bad', `bot-${'x'.repeat(110)}`]) {
    await assert.rejects(
      () => supported.create({ ownerId: 'user-one', persistentBrowserSpaceId: invalidSpaceId }),
      { code: 'COMPUTER_USE_NOT_FOUND' },
      `create 应拒绝非法空间 ID: ${invalidSpaceId}`,
    );
  }
  const vm2 = await supported.create({ ownerId: 'user-one' });
  assert.throws(
    () => supported.agent(vm2.id, 'session-invalid', undefined, { persistentBrowserSpaceId: 'space-one' }),
    { code: 'COMPUTER_USE_NOT_FOUND' },
  );
  await supported.destroy(vm2.id);
  await supported.shutdown();

  // 3. 远端不支持 persistentProfile 时拒绝持久化空间，不静默降级
  const unsupported = new RemoteVmRuntime({
    provider: new FixedRemoteVmLeaseProvider('rcodex-chrome', async () => ({
      available: true,
      vnc: true,
      persistentProfile: false,
    })),
    agent: agentOpts,
  });
  await assert.rejects(
    () => unsupported.create({ ownerId: 'user-one', persistentBrowserSpaceId: 'bot-analyst-1' }),
    { code: 'COMPUTER_USE_UNAVAILABLE' },
  );
  await unsupported.shutdown();
});
