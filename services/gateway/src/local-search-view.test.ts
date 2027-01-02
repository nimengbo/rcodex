import assert from "node:assert/strict";
import test from "node:test";
import { searchLocalScopedEntries } from "./memory-bridge/memory-bridge-service.js";
import type { MemoryEntryIndexRecord } from "./memory-bridge/memory-governance-types.js";

const entry: MemoryEntryIndexRecord = {
  id: "local", uri: "viking://resources/projects/sample/decisions/local.md",
  projectId: "sample", scope: "project", version: 1, kind: "decision",
  tier: "L2_EXPERIENCE", status: "active", pinned: true,
  title: "AbC", abstract: "缓存 _id", relatedPaths: [" /Lib\\Core ", "工具/代码", "x"],
  hitCount: 0, readCount: 0, createdAt: "2026-01-01", updatedAt: "2026-01-01",
};

test("本地预筛只排除不可能命中的条目，字符乱序与路径首字符碰撞不参与评分", () => {
  const search = (query: string) => searchLocalScopedEntries([entry], query);
  assert.deepEqual(search("acb"), { hits: [], exactPathHit: false });
  assert.equal(search("ABC 缓存 _id").hits[0]?.score, 0.45 + 0.08);
  assert.equal(search("ABC 无关").hits[0]?.score, 0.45 / 2 + 0.08);
  assert.equal(search("检查lib/core").exactPathHit, true);
  assert.equal(search("dir/fix").exactPathHit, true);
  for (const target of ["Lib", "工具/代码/说明", "X/child"]) {
    const result = searchLocalScopedEntries([entry], "", { targetPaths: [target] });
    assert.equal(result.exactPathHit, true);
    assert.equal(result.hits[0]?.score, 0.55 + 0.08);
  }
  assert.equal(searchLocalScopedEntries([entry], "", { targetPaths: ["lib/core2"] }).exactPathHit, false);
});

test("本地预筛命中后仍过滤噪声 URI、非目标范围、陈旧和遗忘记录", () => {
  const result = searchLocalScopedEntries([
    { ...entry, uri: "viking://resources/projects/sample/repo-map/a" },
    { ...entry, uri: "viking://resources/projects/sample/rules/LEGACY-memory.md" },
    { ...entry, scope: "user" }, { ...entry, status: "stale" }, { ...entry, status: "forgotten" },
  ], "ABC lib/core", { scope: "project", excludeStale: true });
  assert.deepEqual(result, { hits: [], exactPathHit: false });
});
