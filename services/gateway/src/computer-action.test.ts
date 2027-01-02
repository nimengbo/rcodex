import test from "node:test";
import assert from "node:assert/strict";
import { parseComputerAction as parse, parseComputerActionBatch } from "./computer-use/computer-action.js";
import { computerUseErrorResponse, ComputerUseError, COMPUTER_USE_ERROR_CODES } from "./computer-use/computer-use-errors.js";
import { readComputerUseConfig } from "./computer-use/computer-use-config.js";
const display = { width: 1280, height: 900 };
const valid = [ { type: "screenshot" }, { type: "zoom", region: [0, 0, 1280, 900] },
  ...["left_click", "double_click", "right_click"].map(type => ({ type, coordinate: [1279, 899] })),
  { type: "drag", start: [0, 0], end: [1279, 899] }, { type: "scroll", direction: "up", amount: 20 },
  { type: "type", text: "中".repeat(4096) }, { type: "keypress", keys: ["Control", "a"] },
  { type: "wait", milliseconds: 50 }, { type: "wait", milliseconds: 10000 } ];
for (const action of valid) test(`动作白名单接受 ${action.type}`, () => assert.deepEqual(parse(action, display), action));
const invalid = [null, [], { type: "shell", command: "id" }, { type: "javascript", code: "1" },
  { type: "navigate", url: "file:///etc/passwd" }, { type: "screenshot", path: "/tmp/picture" },
  ...[[-1, 0], [1280, 0], [0, 900], [NaN, 0], [Infinity, 0], [0.5, 1], [1, "1"]].map(coordinate => ({ type: "left_click", coordinate })),
  { type: "zoom", region: [1279, 0, 2, 1] }, { type: "zoom", region: [0, 0, 0, 1] },
  { type: "type", text: "x".repeat(4097) }, { type: "scroll", direction: "up", amount: 21 },
  { type: "scroll", direction: "down", amount: 0 }, { type: "scroll", direction: "up", amount: 1.5 },
  { type: "scroll", direction: "diagonal", amount: 1 }, { type: "keypress", keys: ["F13"] },
  { type: "keypress", keys: ["a", "b"] }, { type: "keypress", keys: ["Control", "Control", "A"] },
  { type: "keypress", keys: Array(9).fill("a") }, { type: "keypress", keys: [] },
  { type: "wait", milliseconds: 49 }, { type: "wait", milliseconds: 10001 } ];
invalid.forEach((a, i) => test(`非法动作拒绝 ${i}`, () => assert.throws(() => parse(a, display), ComputerUseError)));
test("拒绝非法显示区域和超过五个连续动作", () => {
  assert.throws(() => parse({ type: "screenshot" }, { width: 1921, height: 1200 }));
  assert.throws(() => parseComputerActionBatch(Array(6).fill({ type: "screenshot" }), display));
  assert.equal(parseComputerActionBatch(Array(5).fill({ type: "screenshot" }), display).length, 5);
});
test("错误响应固定脱敏、禁缓存", () => {
  assert.deepEqual(computerUseErrorResponse(new Error("password=TOPSECRET")), {
    status: 502, headers: { "Cache-Control": "no-store" }, body: { error: "COMPUTER_USE_VM_FAILED" } });
  for (const code of COMPUTER_USE_ERROR_CODES) assert.equal(computerUseErrorResponse(new ComputerUseError(code)).body.error, code);
});
test("功能默认关闭，严格拒绝超硬配额", () => {
  assert.equal(readComputerUseConfig({}).enabled, false);
  assert.equal(readComputerUseConfig({ COMPUTER_USE_ENABLED: "true" }).enabled, true);
  for (const [key, value] of [["MAX_CONCURRENT", "3"], ["MEMORY_MIB", "8193"], ["CPUS", "5"],
    ["DISK_GIB", "31"], ["TASK_TIMEOUT_MS", "14400001"], ["MAX_ACTIONS", "1001"],
    ["ACTION_TIMEOUT_MS", "60001"], ["IDLE_TIMEOUT_MS", "1800001"], ["MAX_CONCURRENT", "NaN"]])
    assert.throws(() => readComputerUseConfig({ COMPUTER_USE_ENABLED: "true", [`COMPUTER_USE_${key}`]: value }));
});

test("关闭功能时无效VM参数不影响普通Gateway启动", () => {
  assert.equal(readComputerUseConfig({ COMPUTER_USE_MAX_CONCURRENT: "invalid" }).enabled, false);
});
