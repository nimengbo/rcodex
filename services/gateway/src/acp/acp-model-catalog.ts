import { encodeInlineWebp } from "../image-thumbnail-service.js";
import fs from "node:fs/promises";
import { pathToFileURL } from "node:url";
import type { SessionConfigOption, Usage as AcpUsage } from "@agentclientprotocol/sdk";
import {
  MAX_INLINE_ATTACHMENT_BYTES,
  resolveImageAttachmentMimeType,
  resolveInlineImageMimeType,
} from "../attachment.js";
import type { ModelReasoningCapabilities } from "../model-reasoning-capabilities.js";
import type { SessionAttachment, SessionReasoningEffort } from "../session.js";
import { createAcpError, type AcpAgentProfile } from "./acp-profile.js";

const CANONICAL_EFFORT_ORDER = ["low", "medium", "high", "xhigh", "max"] as const;
const ACP_INLINE_IMAGE_BYTES = 2 * 1024 * 1024;

export interface AcpModelOption {
  id: string;
  label: string;
  supportedReasoningEfforts?: SessionReasoningEffort[];
  reasoning?: ModelReasoningCapabilities;
}

export interface AcpSessionModelsInfo {
  availableModels?: Array<{ modelId?: string; name?: string }>;
  currentModelId?: string;
}

export interface AcpPromptCapabilities {
  image?: boolean;
  embeddedContext?: boolean;
}

export function cloneAcpModelOptions(models: AcpModelOption[]): AcpModelOption[] {
  return models.map((model) => ({
    ...model,
    ...(model.supportedReasoningEfforts
      ? { supportedReasoningEfforts: [...model.supportedReasoningEfforts] }
      : {}),
    ...(model.reasoning ? { reasoning: structuredClone(model.reasoning) } : {}),
  }));
}

export function selectConfigValues(
  option: SessionConfigOption | undefined,
): Array<{ value: string; name: string }> {
  if (!option || option.type !== "select" || !Array.isArray(option.options)) return [];
  return option.options
    .flatMap((item) => ("value" in item ? [item] : item.options))
    .map((item) => ({ value: item.value.trim(), name: item.name.trim() || item.value.trim() }))
    .filter((item) => Boolean(item.value));
}

export function modelOptionsFromConfig(
  options: SessionConfigOption[] | undefined,
): AcpModelOption[] {
  const result: AcpModelOption[] = [];
  const seen = new Set<string>();
  for (const option of options ?? []) {
    if (option.type !== "select" || (option.category !== "model" && option.id !== "model")) continue;
    for (const value of selectConfigValues(option)) {
      if (seen.has(value.value)) continue;
      seen.add(value.value);
      result.push({ id: value.value, label: value.name });
    }
  }
  return result;
}

export function modelOptionsFromSessionResult(
  profile: Pick<AcpAgentProfile, "provider" | "reasoningSource">,
  options: SessionConfigOption[] | undefined,
  modelsInfo?: AcpSessionModelsInfo,
): AcpModelOption[] {
  const baseModels = modelOptionsFromConfig(options);
  if (baseModels.length === 0) return [];
  const reasoningSource = profile.reasoningSource ?? `${profile.provider}-acp`;
  const thoughtOption = options?.find(
    (option) =>
      option.type === "select"
      && (option.category === "thought_level" || option.id === "thought_level"),
  );
  const thoughtValues = selectConfigValues(thoughtOption);
  const effortLabels = new Map<string, string>(thoughtValues.map((item) => [item.value, item.name]));
  const knownEfforts = new Set<string>([...CANONICAL_EFFORT_ORDER, ...effortLabels.keys()]);
  const currentModelId = currentConfigValue(options, "model");
  const currentThought = currentConfigValue(options, "thought_level");
  const availableIds = new Set(
    (modelsInfo?.availableModels ?? [])
      .map((item) => (typeof item.modelId === "string" ? item.modelId.trim() : ""))
      .filter(Boolean),
  );

  // 仅当 availableModels 中确实存在 `<modelId>-<effort>` 变体命名时才按变体拆分；
  // 否则若 configOptions 声明了 thought_level，直接回退使用该档位列表，避免非变体目录被误判为不支持推理。
  const hasEffortVariants =
    availableIds.size > 0
    && baseModels.some((model) => {
      const prefix = `${model.id}-`;
      for (const variantId of availableIds) {
        if (variantId.startsWith(prefix) && knownEfforts.has(variantId.slice(prefix.length))) {
          return true;
        }
      }
      return false;
    });

  return baseModels.map((model) => {
    let matchedEfforts: string[] = [];
    if (hasEffortVariants) {
      const prefix = `${model.id}-`;
      for (const variantId of availableIds) {
        if (!variantId.startsWith(prefix)) continue;
        const suffix = variantId.slice(prefix.length);
        if (knownEfforts.has(suffix) && !matchedEfforts.includes(suffix)) matchedEfforts.push(suffix);
      }
      matchedEfforts.sort((a, b) => {
        const ai = CANONICAL_EFFORT_ORDER.indexOf(a as (typeof CANONICAL_EFFORT_ORDER)[number]);
        const bi = CANONICAL_EFFORT_ORDER.indexOf(b as (typeof CANONICAL_EFFORT_ORDER)[number]);
        return (ai === -1 ? 99 : ai) - (bi === -1 ? 99 : bi);
      });
    } else if (thoughtValues.length > 0) {
      matchedEfforts = thoughtValues.map((item) => item.value);
    }

    if (matchedEfforts.length > 0) {
      const defaultEffort =
        model.id === currentModelId && currentThought && matchedEfforts.includes(currentThought)
          ? currentThought
          : undefined;
      return {
        ...model,
        supportedReasoningEfforts: matchedEfforts,
        reasoning: {
          status: "supported",
          source: reasoningSource,
          efforts: matchedEfforts.map((effort) => ({
            id: effort,
            label: effortLabels.get(effort) ?? effort,
          })),
          ...(defaultEffort ? { defaultEffort } : {}),
        },
      };
    }
    if (availableIds.has(model.id)) {
      return {
        ...model,
        supportedReasoningEfforts: [],
        reasoning: { status: "unsupported", source: reasoningSource, efforts: [] },
      };
    }
    return model;
  });
}

export function readPromptCapabilities(info: {
  agentCapabilities?: unknown;
}): AcpPromptCapabilities | undefined {
  const capabilities = info.agentCapabilities;
  if (!capabilities || typeof capabilities !== "object") return undefined;
  const prompt = (capabilities as { promptCapabilities?: unknown }).promptCapabilities;
  if (!prompt || typeof prompt !== "object") return undefined;
  const value = prompt as Record<string, unknown>;
  return {
    image: value.image === true || (value.image !== null && typeof value.image === "object"),
    embeddedContext:
      value.embeddedContext === true
      || (value.embeddedContext !== null && typeof value.embeddedContext === "object"),
  };
}

export function hasConfigOptionId(options: SessionConfigOption[], id: string): boolean {
  return options.some(
    (option) => option.type === "select" && (option.id === id || option.category === id),
  );
}

export function configOptionId(
  options: SessionConfigOption[] | undefined,
  id: string,
): string | undefined {
  return options?.find(
    (option) => option.type === "select" && (option.id === id || option.category === id),
  )?.id;
}

export function hasConfigOptionValue(
  options: SessionConfigOption[],
  id: string,
  value: string,
): boolean {
  const target = options.find(
    (option) => option.type === "select" && (option.id === id || option.category === id),
  );
  return selectConfigValues(target).some((item) => item.value === value);
}

export function currentConfigValue(
  options: SessionConfigOption[] | undefined,
  id: string,
): string | undefined {
  const target = options?.find(
    (option) => option.type === "select" && (option.id === id || option.category === id),
  );
  return target && typeof target.currentValue === "string" ? target.currentValue : undefined;
}

export function hasModelOption(options: SessionConfigOption[], model: string): boolean {
  return modelOptionsFromConfig(options).some((option) => option.id === model);
}

export function resolveEffectiveAcpModel(
  options: SessionConfigOption[] | undefined,
  modelsInfo?: AcpSessionModelsInfo,
): { id: string; label: string } | undefined {
  const id = currentConfigValue(options, "model")?.trim() || modelsInfo?.currentModelId?.trim();
  if (!id) return undefined;
  const configLabel = modelOptionsFromConfig(options).find((model) => model.id === id)?.label;
  const availableLabel = modelsInfo?.availableModels?.find((model) => model.modelId?.trim() === id)?.name?.trim();
  return { id, label: (configLabel !== id && configLabel) || availableLabel || id };
}

export async function buildAcpPromptContent(
  profile: AcpAgentProfile,
  prompt: string,
  attachments: SessionAttachment[],
  capabilities?: AcpPromptCapabilities,
): Promise<Array<Record<string, unknown>>> {
  const content: Array<Record<string, unknown>> = [{ type: "text", text: prompt }];
  let inlineImageBytes = 0;
  // 原图读取也有独立预算，避免多张超大附件反复触发解码。
  let conversionBudget = MAX_INLINE_ATTACHMENT_BYTES;
  for (const attachment of attachments) {
    const uri = pathToFileURL(attachment.absolutePath).href;
    if (
      attachment.kind === "image"
      && capabilities?.image
      && attachment.size > 0
      && attachment.size <= MAX_INLINE_ATTACHMENT_BYTES
      && inlineImageBytes < ACP_INLINE_IMAGE_BYTES
      && (inlineImageBytes + attachment.size <= ACP_INLINE_IMAGE_BYTES || attachment.size <= conversionBudget)
    ) {
      conversionBudget -= attachment.size;
      const stat = await fs.stat(attachment.absolutePath);
      if (stat.size !== attachment.size) throw createAcpError(profile, "failed");
      const bytes = await fs.readFile(attachment.absolutePath);
      if (bytes.byteLength !== attachment.size) throw createAcpError(profile, "failed");
      // 兜底归一化图片 MIME：仅对上游原生支持的 4 种格式（PNG/JPEG/WebP/GIF）内联为 image 块；
      // 遇到 HEIC/HEIF/AVIF（即使伪装 .png）或未知二进制时回退为 resource_link，避免触发 400 Unable to process input image。
      const resolvedInlineMime = resolveInlineImageMimeType(
        attachment.originalName,
        attachment.mimeType,
        bytes,
      );
      const frame = resolvedInlineMime ? await encodeInlineWebp(bytes) : undefined;
      if (resolvedInlineMime && inlineImageBytes + (frame?.length ?? attachment.size) <= ACP_INLINE_IMAGE_BYTES) {
        content.push({
          type: "image",
          mimeType: frame ? "image/webp" : resolvedInlineMime,
          data: (frame ?? bytes).toString("base64"),
          uri,
        });
        inlineImageBytes += frame?.length ?? attachment.size;
        continue;
      }
      const detectedMime = resolveImageAttachmentMimeType(
        attachment.originalName,
        attachment.mimeType,
        bytes,
      );
      content.push({
        type: "resource_link",
        name: attachment.originalName,
        uri,
        mimeType: detectedMime ?? attachment.mimeType,
        size: attachment.size,
        description: detectedMime && detectedMime !== attachment.mimeType
          ? `rCodex 上传的附件（真实编码为 ${detectedMime}，非原生内联图片格式，请按需转换或读取）。`
          : "rCodex 上传的附件，请按需读取。",
      });
      continue;
    }
    content.push({
      type: "resource_link",
      name: attachment.originalName,
      uri,
      mimeType: attachment.mimeType,
      size: attachment.size,
      description: "rCodex 上传的附件，请按需读取。",
    });
    if (attachment.extractedTextAbsolutePath) {
      content.push({
        type: "resource_link",
        name: `${attachment.originalName}.extracted.txt`,
        uri: pathToFileURL(attachment.extractedTextAbsolutePath).href,
        mimeType: "text/plain",
      });
    }
  }
  return content;
}

function nonNegativeInt(value: unknown): number {
  return typeof value === "number" && Number.isFinite(value) && value > 0 ? Math.trunc(value) : 0;
}

/**
 * 将 ACP `session/prompt` 返回的单轮 `usage` 归一化为 Gateway 统一的 `thread/tokenUsage/updated` 载荷。
 * 当 `inputTokens` 不含 `cachedReadTokens` 时自动对齐为含缓存的总输入量，与 Gateway `usage-ledger` 契约一致。
 */
export function normalizeAcpTurnTokenUsage(
  usage: AcpUsage | null | undefined,
  modelContextWindow?: number,
  contextUsedTokens?: number,
): Record<string, unknown> | undefined {
  if (!usage || typeof usage !== "object") return undefined;
  const rawInput = nonNegativeInt(usage.inputTokens);
  const cachedRead = nonNegativeInt(usage.cachedReadTokens);
  const cachedWrite = nonNegativeInt(usage.cachedWriteTokens);
  const output = nonNegativeInt(usage.outputTokens);
  const reasoning = nonNegativeInt(usage.thoughtTokens);
  const explicitTotal = nonNegativeInt(usage.totalTokens);

  if (
    rawInput === 0
    && cachedRead === 0
    && cachedWrite === 0
    && output === 0
    && explicitTotal === 0
  ) {
    return undefined;
  }

  const inputExcludesCache =
    cachedRead > 0 && (explicitTotal === 0 || rawInput + cachedRead + output <= explicitTotal);
  const inputTokens = inputExcludesCache
    ? rawInput + cachedRead + cachedWrite
    : rawInput + cachedWrite;
  const totalTokens = explicitTotal > 0 ? explicitTotal : inputTokens + output;

  const block = {
    totalTokens,
    inputTokens,
    cachedInputTokens: cachedRead,
    outputTokens: output,
    reasoningOutputTokens: reasoning,
  };
  const contextTokens = nonNegativeInt(contextUsedTokens);
  return {
    mode: "delta",
    total: block,
    // 整轮计账与当前上下文快照不能混用：turnUsage 记录整轮消耗，last 仅保留上下文占用快照。
    turnUsage: block,
    last: {
      inputTokens: contextTokens,
      cachedInputTokens: 0,
      outputTokens: 0,
      totalTokens: contextTokens,
    },
    ...(modelContextWindow && modelContextWindow > 0 ? { modelContextWindow } : {}),
  };
}
