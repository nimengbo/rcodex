import assert from "node:assert/strict";
import test from "node:test";

import { ThrottledSnapshotWriter } from "./test-support/throttled-snapshot-writer.test.js";

function createHarness() {
  const written: number[] = [];
  const timers: Array<() => void> = [];
  let getterCalls = 0;
  const writer = new ThrottledSnapshotWriter<number>({
    filePath: "/unused.json",
    intervalMs: 1_000,
    label: "test",
    setTimer: (callback) => {
      timers.push(callback);
      return {};
    },
    clearTimer: () => {
      timers.length = 0;
    },
    writer: {
      enqueue: (value) => written.push(value),
      flush: async () => undefined,
    },
  });
  const mark = (value: number) => writer.markDirty(() => {
    getterCalls += 1;
    return value;
  });
  return { writer, written, timers, mark, getterCalls: () => getterCalls };
}

test("节流窗口内多次变更只取一次最新快照", () => {
  const harness = createHarness();
  harness.mark(1);
  harness.mark(2);
  harness.mark(3);
  assert.equal(harness.timers.length, 1);
  assert.equal(harness.getterCalls(), 0);

  harness.timers.shift()!();
  assert.deepEqual(harness.written, [3]);
  assert.equal(harness.getterCalls(), 1);

  harness.mark(4);
  assert.equal(harness.timers.length, 1);
});

test("flush 立即写出未到期的变更并取消定时器", async () => {
  const harness = createHarness();
  harness.mark(7);
  await harness.writer.flush();
  assert.deepEqual(harness.written, [7]);
  assert.equal(harness.timers.length, 0);

  await harness.writer.flush();
  assert.deepEqual(harness.written, [7]);
});
