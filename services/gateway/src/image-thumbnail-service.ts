import { tmpdir } from "node:os";
import { execFile } from "node:child_process";
import { createHash, randomUUID } from "node:crypto";
import { constants, type Stats } from "node:fs";
import fs, { type FileHandle } from "node:fs/promises";
import type http from "node:http";
import path from "node:path";
import { promisify } from "node:util";
import { buildPrivateImageCacheHeaders, writeNotModifiedIfMatched } from "./http-image-cache.js";
import { piImageHeader } from "./pi-agent-image-header.js";
import { sessionFileETag } from "./session-file-access.js";

const run = promisify(execFile);
const MiB = 1024 * 1024;
const readFlags = constants.O_RDONLY | (constants.O_NOFOLLOW ?? 0) | (constants.O_NONBLOCK ?? 0);
const formats = new Map([[".jpg", "jpeg"], [".jpeg", "jpeg"], [".gif", "gif"], [".png", "png"], [".webp", "webp"]]);
type Header = NonNullable<ReturnType<typeof piImageHeader>>;
type Source = { handle: FileHandle; stats: Stats; absolutePath: string };
type Job = Source & { width: number; header: Header; root: string; key: string };

async function read(handle: FileHandle, size: number) {
  const bytes = Buffer.alloc(size);
  const { bytesRead } = await handle.read(bytes, 0, size, 0);
  return bytes.subarray(0, bytesRead);
}

// 逐块跳过调色板和压缩数据，头部无法覆盖第二帧时不把未知误报为静态。
function animated(b: Buffer): boolean | undefined {
  let pos = 13 + ((b[10] & 128) ? 6 << (b[10] & 7) : 0), frames = 0;
  while (pos < b.length) {
    const tag = b[pos++];
    if (tag === 59) return false;
    if (tag === 44) {
      if (++frames === 2) return true;
      const flags = b[pos + 8];
      pos += 10 + ((flags & 128) ? 6 << (flags & 7) : 0);
    } else if (tag === 33) pos++;
    else break;
    while (pos < b.length && b[pos]) pos += b[pos] + 1;
    pos++;
  }
  return undefined;
}

async function inspect(source: Source) {
  const bytes = await read(source.handle, Math.min(source.stats.size, 256 * 1024));
  const header = piImageHeader(bytes);
  if (!header?.width || !header.height || header.mimeType !== "image/" + formats.get(path.extname(source.absolutePath).toLowerCase())) return;
  return { ...header, isAnimatedGif: header.mimeType === "image/gif" ? animated(bytes) : false };
}

export async function imageMetadata(absolutePath: string, opened?: FileHandle, expectedETag?: string) {
  if (!formats.has(path.extname(absolutePath).toLowerCase())) return {};
  const handle = opened ?? await fs.open(absolutePath, readFlags).catch(() => undefined);
  if (!handle) return {}; // 可选元数据不可读取时保留原解析结果。
  try {
    const stats = await handle.stat();
    if (expectedETag && sessionFileETag(stats) !== expectedETag) return {};
    const h = stats.isFile() && await inspect({ handle, stats, absolutePath });
    return h ? { imageWidth: h.width, imageHeight: h.height, isAnimatedGif: h.isAnimatedGif } : {};
  } finally { if (!opened) await handle.close(); }
}

const options = () => ({
  shell: false, windowsHide: true, killSignal: "SIGKILL", maxBuffer: 64 * 1024,
  env: { PATH: process.env.PATH, SystemRoot: process.env.SystemRoot },
} as const);
let available: Promise<string[]> | undefined;
async function probe() {
  const names = ["cwebp", "ffmpeg", ...(process.platform === "darwin" ? ["sips"] : [])];
  return (await Promise.all(names.map(async name => {
    try { await run(name, [name === "sips" ? "--version" : "-version"], { ...options(), timeout: 1000 }); return name; }
    catch { return ""; } // 未安装、版本不兼容或探测超时均跳过。
  }))).filter(Boolean);
}

async function encode(job: Pick<Job, "header" | "width">, input: string, output: string) {
  const until = Date.now() + 5000;
  const format = job.header.mimeType.slice(6);
  const w = String(Math.min(job.width, job.header.width));
  for (const name of await (available ??= probe())) {
    if (name === "cwebp" && format === "gif") continue;
    if (Date.now() >= until) break;
    // 输入均为私有临时目录下的绝对路径；ffmpeg 不支持在 -i 后加 --，强制图片解复用器。
    const args = name === "ffmpeg" ? ["-nostdin", "-v", "error", "-y", "-protocol_whitelist", "file",
      "-max_pixels", "50000000", "-threads", "1", "-f", format === "gif" ? "gif" : format + "_pipe",
      "-i", input, "-frames:v", "1", "-vf", "scale=" + w + ":-1", "-threads", "1",
      "-c:v", "libwebp", "-quality", "78", "-f", "webp", output]
      : name === "cwebp" ? ["-quiet", "-q", "78", "-resize", w, "0", "-o", output, "--", input]
      : ["-s", "format", "webp", "-s", "formatOptions", "78", "--resampleWidth", w, "--out", output, "--", input];
    try {
      await run(name, args, { ...options(), timeout: Math.max(1, until - Date.now()) });
      return;
    } catch (error) {
      if ((error as NodeJS.ErrnoException & { killed?: boolean }).killed) throw error;
    }
  }
  throw new Error("thumbnail_encoder_unavailable");
}

async function directory(dir: string) {
  await fs.mkdir(dir, { mode: 0o700 }).catch(error => { if (error.code !== "EEXIST") throw error; });
  if (await fs.realpath(dir) !== dir) throw new Error("thumbnail_unsafe_directory");
}

// 启动后首次写入异步恢复索引。命中只更新内存顺序，按分钟合并磁盘时间戳更新。
class DiskLRU {
  private files = new Map<string, number>();
  private total = 0;
  private pending = Promise.resolve();
  private root = "";
  private async load(root: string) {
    const entries: { file: string; size: number; at: number }[] = [];
    for (const bucket of await fs.readdir(root, { withFileTypes: true })) {
      if (!bucket.isDirectory() || !/^[a-f0-9]{2}$/.test(bucket.name)) continue;
      const dir = path.join(root, bucket.name);
      for (const leaf of await fs.readdir(dir)) {
        if (!/^[a-f0-9]{64}\.webp$/.test(leaf)) continue;
        const file = path.join(dir, leaf);
        const st = await fs.lstat(file);
        if (st.isFile()) entries.push({ file, size: st.size, at: st.atimeMs });
      }
    }
    this.files.clear();
    this.total = 0;
    for (const e of entries.sort((a, b) => a.at - b.at)) this.touch(e.file, e.size);
    this.root = root;
  }
  hit(file: string) {
    const size = this.files.get(file);
    if (size !== undefined) this.touch(file, size);
  }
  private touch(file: string, size: number) {
    this.total += size - (this.files.get(file) ?? 0);
    this.files.delete(file);
    this.files.set(file, size);
  }
  publish(root: string, tmp: string, file: string, size: number) {
    const task = this.pending.then(async () => {
      if (this.root !== root) await this.load(root);
      while (this.total + size > 256 * MiB || this.files.size >= 2000) {
        const [old, bytes] = this.files.entries().next().value!;
        // 历史桶可能被外部替换，清理前重新确认父目录。
        if (await fs.realpath(path.dirname(old)) !== path.dirname(old)) throw new Error("thumbnail_unsafe_eviction");
        await fs.rm(old, { force: true });
        this.total -= bytes;
        this.files.delete(old);
      }
      await fs.rename(tmp, file);
      this.touch(file, size);
    });
    this.pending = task.catch(() => { this.root = ""; }); // 本次错误由调用方回落，下次重建索引。
    return task;
  }
}

const disk = new DiskLRU();
async function generate(job: Job) {
  const { root, key, handle, stats } = job;
  const dir = path.join(root, key.slice(0, 2));
  await directory(path.dirname(root));
  await directory(root);
  await directory(dir);
  const file = path.join(dir, key + ".webp");
  try {
    const cached = await fs.open(file, readFlags);
    try {
      const st = await cached.stat();
      if (!st.isFile() || st.size > 16 * MiB) throw new Error("invalid_thumbnail");
      const data = await read(cached, st.size);
      const h = piImageHeader(data);
      if (data.length === st.size && h?.mimeType === "image/webp" && h.width <= job.width) {
        disk.hit(file);
        if (Date.now() - st.atimeMs > 60000) await cached.utimes(new Date(), st.mtime);
        return data;
      }
    } finally { await cached.close(); }
  } catch (error) { if ((error as NodeJS.ErrnoException).code !== "ENOENT") throw error; }

  // 从已授权句柄复制快照，绝不让子进程重新按用户路径打开文件。
  const data = await read(handle, stats.size);
  if (data.length !== stats.size || sessionFileETag(await handle.stat()) !== sessionFileETag(stats)) return;
  const tmp = path.join(dir, randomUUID() + ".tmp");
  const input = tmp + path.extname(job.absolutePath);
  try {
    await fs.writeFile(input, data, { flag: "wx", mode: 0o600 });
    await encode(job, input, tmp);
    const st = await fs.lstat(tmp);
    if (!st.isFile() || st.size > 16 * MiB) return;
    const result = await fs.readFile(tmp);
    const h = piImageHeader(result);
    if (h?.mimeType !== "image/webp" || h.width > job.width) return;
    await fs.chmod(tmp, 0o600);
    await disk.publish(root, tmp, file, result.length);
    return result;
  } finally { await Promise.all([input, tmp].map(f => fs.rm(f, { force: true }))); }
}

export class ThumbnailQueue {
  private running = 0;
  private waiting = new Set<() => void>();
  private flights = new Map<string, Promise<Buffer | undefined>>();
  constructor(private waitMs = 5000) {}
  run(key: string, work: () => Promise<Buffer | undefined>) {
    const existing = this.flights.get(key);
    if (existing) return existing;
    if (this.waiting.size >= 8) return Promise.resolve(undefined);
    const result = this.execute(work).finally(() => this.flights.delete(key));
    this.flights.set(key, result);
    return result;
  }
  private async execute(work: () => Promise<Buffer | undefined>) {
    if (this.running >= 2) {
      const ready = await new Promise<boolean>(resolve => {
        const resume = () => { clearTimeout(timer); resolve(true); };
        const timer = setTimeout(() => { this.waiting.delete(resume); resolve(false); }, this.waitMs);
        this.waiting.add(resume);
      });
      if (!ready) return;
    } else this.running++;
    try { return await work(); }
    catch { return undefined; } // 缓存或编码器故障不阻断原图。
    finally {
      const next = this.waiting.values().next().value;
      if (next) { this.waiting.delete(next); next(); } else this.running--;
    }
  }
}
const queue = new ThumbnailQueue();

export async function serveImageVariant(
  req: http.IncomingMessage, res: http.ServerResponse, params: URLSearchParams,
  source: Source, dataDir: string, immutable = false,
): Promise<boolean> {
  const { stats, absolutePath } = source;
  const h = await inspect(source);
  res.setHeader("X-Image-Variant", "original");
  res.setHeader("X-Image-Original-Bytes", stats.size);
  res.setHeader("X-Content-Type-Options", "nosniff");
  if (!h) return false;
  res.setHeader("X-Image-Width", h.width);
  res.setHeader("X-Image-Height", h.height);
  res.setHeader("X-Image-Original-Mime", h.mimeType);
  if (params.get("variant") !== "thumb") return false;
  const width = Math.max(0, Number(params.get("w") ?? 720)) <= 540 ? 360 : 720;
  if (stats.size > 25 * MiB || h.width > 12000 || h.height > 12000 || h.width * h.height > 50000000
    || (h.mimeType === "image/gif" ? stats.size <= 500 * 1024 : stats.size <= 100 * 1024 && h.width <= width)) return false;
  const [base, real] = await Promise.all([fs.realpath(dataDir), fs.realpath(absolutePath)]).catch(() => []);
  if (!base || !real) return false;
  const current = await fs.stat(real).catch(() => undefined);
  if (!current || sessionFileETag(current) !== sessionFileETag(stats)) {
    res.writeHead(412, { "Cache-Control": "private, no-store" }).end();
    return true;
  }
  const root = path.join(base, "cache", "image-thumbs");
  const key = createHash("sha256").update([real, stats.mtimeMs, stats.size, width, "webp78"].join("|")).digest("hex");
  const data = await queue.run(path.join(root, key), () => generate({ ...source, root, key, width, header: h }));
  if (!data) return false;
  if (sessionFileETag(await source.handle.stat()) !== sessionFileETag(stats)) {
    res.writeHead(412, { "Cache-Control": "private, no-store" }).end();
    return true;
  }
  const cache = buildPrivateImageCacheHeaders({ stats, immutable, etag: '"thumb-' + key.slice(0, 24) + '"' });
  res.setHeader("X-Image-Variant", "thumb");
  res.setHeader("Content-Type", "image/webp");
  res.setHeader("Content-Disposition", 'inline; filename="thumbnail.webp"');
  if (!writeNotModifiedIfMatched(req, res, cache)) {
    res.writeHead(200, { "Content-Length": data.length, ETag: cache.etag, "Cache-Control": cache.cacheControl,
      "Last-Modified": cache.lastModified });
    res.end(req.method === "HEAD" ? undefined : data);
  }
  return true;
}

// ACP 只转换已读取的快照，限制并发，不向缩略图持久缓存写入附件。
let inlineEncoders = 0;
export async function encodeInlineWebp(bytes: Buffer) {
  const threshold = Number(process.env.RCODEX_ACP_IMAGE_COMPRESS_THRESHOLD_BYTES);
  if (bytes.length <= (Number.isSafeInteger(threshold) && threshold > 0 ? threshold : 256 * 1024)
      || inlineEncoders >= 2) return;
  const header = piImageHeader(bytes);
  if (!header || header.mimeType === "image/gif" || !header.width || !header.height ||
      header.width * header.height > 50_000_000 ||
      (header.mimeType === "image/png" && bytes.includes("acTL")) ||
      (header.mimeType === "image/webp" && (bytes[20] & 2) && bytes.toString("ascii",12,16) === "VP8X")) return;
  const width = Math.floor(header.width * Math.min(1, 1280 / Math.max(header.width, header.height)));
  if (!width) return;
  inlineEncoders++;
  let dir: string | undefined;
  try {
    dir = await fs.mkdtemp(path.join(tmpdir(), "rcodex-inline-"));
    const input = path.join(dir, "source." + header.mimeType.slice(6));
    const output = path.join(dir, "frame.webp");
    await fs.writeFile(input, bytes, { mode: 0o600 });
    await encode({ header, width }, input, output);
    if ((await fs.stat(output)).size >= bytes.length) return;
    const frame = await fs.readFile(output);
    const result = piImageHeader(frame);
    if (result?.mimeType === "image/webp" && Math.max(result.width, result.height) <= 1280) return frame;
    return undefined;
  } catch {
    // 工具缺失、超时或无效图片时保留原内联策略。
    return;
  } finally {
    inlineEncoders--;
    if (dir) await fs.rm(dir, { recursive: true, force: true }).catch(() => console.warn("[ACP] 临时图片清理失败"));
  }
}
