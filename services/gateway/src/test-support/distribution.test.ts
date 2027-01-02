import { existsSync } from "node:fs";

// 以导出工具识别内网源码树，不能因单个被测依赖意外丢失就退化成公开测试。
export const internalTree = existsSync(new URL("../../../../scripts/export_opensource_repo.sh", import.meta.url));
