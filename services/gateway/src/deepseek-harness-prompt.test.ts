import assert from "node:assert/strict";
import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import {
  buildDeepSeekHarnessPromptContent,
  deepSeekHarnessPermissionPreset,
  deepSeekHarnessSkillExists,
  withDeepSeekHarnessSkillGesture,
} from "./deepseek-harness-prompt.js";
import type { SessionAttachment } from "./session.js";
import { appendAttachmentPrompt } from "./attachment.js";

function attachment(
  absolutePath: string,
  input: Partial<SessionAttachment> = {},
): SessionAttachment {
  return {
    id: "attachment-1",
    originalName: "screen.png",
    mimeType: "image/png",
    size: 4,
    kind: "image",
    relativePath: ".rcodex/attachments/screen.png",
    absolutePath,
    ...input,
  };
}

test("DeepSeek Harness 权限档位安全映射 ask、auto 和 full", () => {
  assert.equal(deepSeekHarnessPermissionPreset("ask"), "workspace-write");
  assert.equal(deepSeekHarnessPermissionPreset("auto"), "workspace-write");
  assert.equal(deepSeekHarnessPermissionPreset("full"), "danger-full-access");
  assert.equal(deepSeekHarnessPermissionPreset(undefined), "workspace-write");
});

test("DeepSeek Harness Skill 使用独立首行手势且按目录精确校验", () => {
  assert.equal(
    withDeepSeekHarnessSkillGesture("检查项目", "systematic-debugging"),
    "/systematic-debugging\n\n检查项目",
  );
  assert.equal(withDeepSeekHarnessSkillGesture("检查项目", undefined), "检查项目");
  assert.equal(deepSeekHarnessSkillExists({
    skills: [{ name: "systematic-debugging" }, { name: "release" }],
  }, "systematic-debugging"), true);
  assert.equal(deepSeekHarnessSkillExists({ skills: [{ name: "release" }] }, "debug"), false);
});

test("DeepSeek Harness Prompt 原生携带图片且普通文件只保留在文本引用中", async () => {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), "rcodex-dsh-prompt-"));
  try {
    const imagePath = path.join(root, "screen.png");
    const filePath = path.join(root, "notes.md");
    await fs.writeFile(imagePath, Buffer.from([0x89, 0x50, 0x4e, 0x47]));
    await fs.writeFile(filePath, "普通文件");

    const content = await buildDeepSeekHarnessPromptContent(
      "检查附件",
      [
        attachment(imagePath),
        attachment(filePath, {
          id: "attachment-2",
          originalName: "notes.md",
          mimeType: "text/markdown",
          size: 12,
          kind: "file",
          relativePath: ".rcodex/attachments/notes.md",
        }),
      ],
    );

    assert.deepEqual(content, [
      { type: "text", text: "检查附件" },
      {
        type: "image",
        mediaType: "image/png",
        data: Buffer.from([0x89, 0x50, 0x4e, 0x47]).toString("base64"),
        name: "screen.png",
      },
    ]);
  } finally {
    await fs.rm(root, { recursive: true, force: true });
  }
});

test("DeepSeek Harness Prompt 拒绝超量或实际超限的图片输入", async () => {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), "rcodex-dsh-prompt-limit-"));
  try {
    const imagePath = path.join(root, "screen.png");
    await fs.writeFile(imagePath, Buffer.alloc(8));
    await assert.rejects(
      buildDeepSeekHarnessPromptContent(
        "检查附件",
        Array.from({ length: 21 }, (_, index) => attachment(imagePath, {
          id: `attachment-${index}`,
        })),
      ),
      /too_many_attachments/,
    );
    await assert.rejects(
      buildDeepSeekHarnessPromptContent("检查附件", [attachment(imagePath, { size: 1 })]),
      /attachment_size_mismatch/,
    );
  } finally {
    await fs.rm(root, { recursive: true, force: true });
  }
});

test("DeepSeek Harness 二进制附件只传工作区文件引用而不读取为图片", async () => {
  const binary = attachment("/not-read/firmware.bin", {
    originalName: "firmware.bin",
    mimeType: "application/octet-stream",
    kind: "file",
    relativePath: ".rcodex/attachments/session-1/firmware.bin",
  });
  const prompt = appendAttachmentPrompt("分析文件", [binary]);
  assert.match(prompt, /\.rcodex\/attachments\/session-1\/firmware\.bin/);
  assert.deepEqual(await buildDeepSeekHarnessPromptContent(prompt, [binary]), [
    { type: "text", text: prompt },
  ]);
});

test("DeepSeek Harness 大图片沿用文件路径，不读取或生成 Base64", async () => {
  const large = attachment("/not-read/large.png", { size: 512 * 1024 ** 2 });
  const prompt = appendAttachmentPrompt("处理大图片", [large]);
  assert.deepEqual(await buildDeepSeekHarnessPromptContent(prompt, [large]), [{ type: "text", text: prompt }]);
});
