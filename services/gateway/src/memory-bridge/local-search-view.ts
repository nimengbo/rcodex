import type { MemoryEntryIndexRecord } from "./memory-governance-types.js";

type LocalSearchView = Pick<MemoryEntryIndexRecord, "relatedPaths" | "title" | "abstract"> & {
  lowerMask: number;
  upperMask: number;
  pathInitials: number;
};

// 仅作必要条件过滤。UTF-16 码元映射到两个 32 位整数，碰撞仍走原字符串匹配，不参与评分。
export function characterMasks(value: string, additional = "") {
  let lowerMask = 0;
  let upperMask = 0;
  for (const text of [value, additional]) {
    for (let i = 0; i < text.length; i++) {
      const code = text.charCodeAt(i);
      if (code & 32) upperMask |= 1 << (code & 31);
      else lowerMask |= 1 << (code & 31);
    }
  }
  return { lowerMask, upperMask };
}

const LOCAL_ENTRY_TEXT_CACHE = new WeakMap<MemoryEntryIndexRecord, LocalSearchView>();

export function getCachedEntrySearchView(entry: MemoryEntryIndexRecord): LocalSearchView {
  const hit = LOCAL_ENTRY_TEXT_CACHE.get(entry);
  if (hit) return hit;
  // 已规范的相对路径可直接复用，只有遇到变化才复制前缀，减少冷扫描分配。
  let normalized: string[] | undefined;
  for (let i = 0; i < entry.relatedPaths.length; i += 1) {
    const raw = entry.relatedPaths[i]!.trim();
    const norm = raw.includes("\\") || raw.startsWith("/")
      ? raw.replace(/\\/g, "/").replace(/^\/+/, "").toLowerCase()
      : raw.toLowerCase();
    if (!normalized && (!norm || norm !== entry.relatedPaths[i])) {
      normalized = entry.relatedPaths.slice(0, i);
    }
    if (normalized && norm) normalized.push(norm);
  }
  const title = entry.title.toLowerCase();
  const abstract = entry.abstract.toLowerCase();
  const relatedPaths = normalized ?? entry.relatedPaths;
  let pathInitials = 0;
  for (const p of relatedPaths) pathInitials |= 1 << (p.charCodeAt(0) & 31);
  const { lowerMask, upperMask } = characterMasks(title, abstract);
  const view = { relatedPaths, title, abstract, pathInitials, lowerMask, upperMask };
  LOCAL_ENTRY_TEXT_CACHE.set(entry, view);
  return view;
}
