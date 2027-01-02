import { ensureImageWorkspaceIgnore } from "./image-workspace-ignore.js";
import { createHash } from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import {
  MAX_GENERATED_IMAGE_BYTES,
  MAX_GENERATED_IMAGES_PER_TURN,
} from "./generated-image-result.js";

const SUPPORTED_IMAGE_EXTENSIONS = new Set([".png", ".jpg", ".jpeg", ".gif", ".webp"]);
const MAX_SCAN_DEPTH = 4;

export interface GeneratedImageSnapshot {
  files: Set<string>;
  capturedAtMs: number;
}

export interface CollectGeneratedImagesInput {
  sessionId: string;
  workspacePath: string;
  snapshot: GeneratedImageSnapshot;
}

export interface GeneratedImageCollector {
  snapshot(): GeneratedImageSnapshot;
  collectNewImages(input: CollectGeneratedImagesInput): string[];
}

interface ImageFile {
  absolutePath: string;
  size: number;
  mtimeMs: number;
}

function defaultGeneratedImagesDirectory(env: NodeJS.ProcessEnv = process.env): string {
  const explicit = env.RCODEX_GENERATED_IMAGES_DIR ?? env.CODEX_GENERATED_IMAGES_DIR;
  if (explicit?.trim()) {
    return path.resolve(explicit.trim());
  }

  const codexHome = env.CODEX_HOME?.trim() || (env.HOME ? path.join(env.HOME, ".codex") : "");
  return codexHome ? path.resolve(codexHome, "generated_images") : "";
}

function sanitizeFilePart(input: string): string {
  const sanitized = input
    .replace(/[^A-Za-z0-9._-]+/g, "-")
    .replace(/^-+|-+$/g, "")
    .slice(0, 80);
  return sanitized || "image";
}

function toPosixPath(input: string): string {
  return input.split(path.sep).join(path.posix.sep);
}

function buildDestinationName(sourcePath: string, mtimeMs: number): string {
  const extension = path.extname(sourcePath).toLowerCase();
  const parent = sanitizeFilePart(path.basename(path.dirname(sourcePath)));
  const baseName = sanitizeFilePart(path.basename(sourcePath, extension));
  const digest = createHash("sha256")
    .update(`${sourcePath}:${mtimeMs}`)
    .digest("hex")
    .slice(0, 10);
  return `${parent}-${baseName}-${digest}${extension}`;
}

export class FileSystemGeneratedImageCollector implements GeneratedImageCollector {
  constructor(private readonly generatedImagesDirectory = defaultGeneratedImagesDirectory()) {}

  snapshot(): GeneratedImageSnapshot {
    return {
      files: new Set(this.listImageFiles().map((file) => file.absolutePath)),
      capturedAtMs: Date.now(),
    };
  }

  collectNewImages(input: CollectGeneratedImagesInput): string[] {
    if (!this.generatedImagesDirectory || !fs.existsSync(this.generatedImagesDirectory)) {
      return [];
    }

    const destinationDirectory = path.resolve(
      input.workspacePath,
      ".rcodex",
      "generated-images",
      input.sessionId,
    );
    fs.mkdirSync(destinationDirectory, { recursive: true });
    ensureImageWorkspaceIgnore(input.workspacePath);

    const copiedRelativePaths: string[] = [];
    const newFiles = this.listImageFiles()
      .filter((file) => !input.snapshot.files.has(file.absolutePath))
      .filter((file) => file.mtimeMs >= input.snapshot.capturedAtMs - 1000)
      .filter((file) => file.size <= MAX_GENERATED_IMAGE_BYTES)
      .sort((left, right) => left.mtimeMs - right.mtimeMs)
      .slice(0, MAX_GENERATED_IMAGES_PER_TURN);

    for (const file of newFiles) {
      const destinationName = buildDestinationName(file.absolutePath, file.mtimeMs);
      const destinationPath = path.resolve(destinationDirectory, destinationName);
      fs.copyFileSync(file.absolutePath, destinationPath);
      copiedRelativePaths.push(
        toPosixPath(path.join(".rcodex", "generated-images", input.sessionId, destinationName)),
      );
    }

    return copiedRelativePaths;
  }

  private listImageFiles(): ImageFile[] {
    if (!this.generatedImagesDirectory || !fs.existsSync(this.generatedImagesDirectory)) {
      return [];
    }

    return this.walkDirectory(this.generatedImagesDirectory, 0);
  }

  private walkDirectory(directory: string, depth: number): ImageFile[] {
    if (depth > MAX_SCAN_DEPTH) {
      return [];
    }

    let entries: fs.Dirent[];
    try {
      entries = fs.readdirSync(directory, { withFileTypes: true });
    } catch {
      return [];
    }

    const files: ImageFile[] = [];
    for (const entry of entries) {
      const absolutePath = path.resolve(directory, entry.name);
      if (entry.isDirectory()) {
        files.push(...this.walkDirectory(absolutePath, depth + 1));
        continue;
      }

      if (!entry.isFile() || !SUPPORTED_IMAGE_EXTENSIONS.has(path.extname(entry.name).toLowerCase())) {
        continue;
      }

      try {
        const stat = fs.statSync(absolutePath);
        files.push({
          absolutePath,
          size: stat.size,
          mtimeMs: stat.mtimeMs,
        });
      } catch {
        // 单个文件读取失败不影响其它图片展示。
      }
    }

    return files;
  }
}
