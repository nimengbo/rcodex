import { createHash } from "node:crypto";
import type { Click } from "./botgroup-review-decision.js";
import type { BotGroupStore } from "./botgroup-store.js";
import {
  BotGroupValidationError, type BotGroupAskUserStatus, type BotGroupDispatchedFromMeta,
  type BotGroupMessage, type BotGroupPendingAskItem,
} from "./botgroup-types.js";

export interface GroupSendInput {
  clientMessageId?: string;
  content: string;
  mentions?: string[];
  senderName?: string;
  attachments?: unknown;
  interrupt?: boolean;
  forceInterrupt?: boolean;
  deliveryMode?: "auto" | "queue";
  sourceMeta?: BotGroupDispatchedFromMeta;
  replyToAskSeq?: number;
  replyToAskId?: string;
  click?: Click;
  replyToSeq?: number;
  quote?: unknown;
  /** 内部续跑参数，路由不接受客户端覆盖。 */
  explicitContinueTaskRootSeq?: number;
  resumeBoardTaskId?: string;
  skipImplicitAskMatch?: boolean;
  overrideMaxHops?: number;
  overrideMaxPingPongRounds?: number;
  isPauseExtension?: boolean;
}

interface Receipt {
  targetSource?: unknown;
  routingTrace?: unknown;
  deduped?: boolean;
  pendingAsk: boolean;
  pendingAskCount: number;
  pendingAskQuestion?: string;
  pendingAsks: BotGroupPendingAskItem[];
}

export interface SentMessage extends Receipt {
  userMessage: BotGroupMessage;
  routedBotIds: string[];
  routeReason: string;
  steeredBotIds: string[];
}

export type SendResult = SentMessage | (Receipt & {
  decisionId?: unknown;
  intentId?: unknown;
  receiptState?: unknown;
  alreadyResolved: true;
  askStatus: BotGroupAskUserStatus;
  resolvedBySeq?: number;
  userMessage?: BotGroupMessage;
});

export function parseClientMessageId(value: unknown) {
  if (value === undefined) return;
  if (typeof value !== "string" || !/^[A-Za-z0-9._:-]{8,128}$/.test(value)) {
    throw new BotGroupValidationError("客户端消息编号格式不正确", "botgroup_invalid_client_message_id", 400);
  }
  return value;
}

function fingerprint(input: GroupSendInput) {
  const attachments = Array.isArray(input.attachments)
    ? input.attachments.map(item => item?.id) : input.attachments;
  const quote = input.quote as { seq?: unknown; messageId?: unknown } | undefined;
  const click = input.click;
  return createHash("sha256").update(JSON.stringify([
    input.content, input.mentions ?? [], attachments ?? [], !!(input.interrupt || input.forceInterrupt),
    input.deliveryMode ?? "auto", input.replyToAskSeq, input.replyToAskId,
    input.replyToSeq ?? quote?.seq ?? quote?.messageId,
    click && [click.optionId, click.reviewRevision, click.clientRequestId],
  ])).digest("hex");
}

function checkFingerprint(a: unknown, b: string) {
  if (a !== b) throw new BotGroupValidationError(
    "该消息编号已用于其他内容", "botgroup_client_message_id_conflict", 409);
}

export interface SendAttempt {
  senderName: string;
  meta: { clientMessageId: string; clientMessageFingerprint: string };
  lookup: (store: BotGroupStore) => Promise<BotGroupMessage | undefined>;
  onAppended: (seq: number) => void;
}

export class GroupSendDedupe {
  private readonly active = new Map<string, { hash: string; promise: Promise<SendResult> }>();
  private readonly committed = new Map<string, { hash: string; seq: number; expires: number }>();

  async run(groupId: string, senderName: string, input: GroupSendInput,
    execute: (attempt: SendAttempt) => Promise<SendResult>): Promise<SendResult> {
    const clientMessageId = parseClientMessageId(input.clientMessageId)!;
    const sender = senderName.trim().normalize("NFC");
    const key = createHash("sha256").update(JSON.stringify([groupId, sender, clientMessageId])).digest("hex");
    const hash = fingerprint(input);
    const existing = this.active.get(key);
    if (existing) {
      checkFingerprint(existing.hash, hash);
      return existing.promise;
    }
    if (this.active.size >= 512) throw new BotGroupValidationError("发送请求繁忙，请稍后重试", "botgroup_busy", 503);
    const remember = (seq: number) => {
      this.committed.delete(key);
      if (this.committed.size >= 512) this.committed.delete(this.committed.keys().next().value!);
      this.committed.set(key, { hash, seq, expires: Date.now() + 15 * 60_000 });
    };
    const promise = execute({
      senderName, meta: { clientMessageId, clientMessageFingerprint: hash },
      // NDJSON 追加即生效，后续广播或台账登记失败也不能再派一次。
      onAppended: remember,
      lookup: async store => {
        const cached = this.committed.get(key);
        const hit = cached && cached.expires > Date.now() ? cached : undefined;
        if (hit) checkFingerprint(hit.hash, hash);
        const page = await store.queryMessages(groupId, hit ? { aroundSeq: hit.seq, limit: 1 } : { limit: 50 });
        const message = page.messages.find(m => m.senderType === "user" && m.meta?.clientMessageId === clientMessageId &&
          m.senderName.trim().normalize("NFC") === sender && (!hit || m.seq === hit.seq));
        if (message) {
          checkFingerprint(message.meta?.clientMessageFingerprint, hash);
          if (!hit) remember(message.seq);
        } else if (hit) {
          throw new BotGroupValidationError("消息已接收，正在核对记录", "botgroup_busy", 503);
        }
        return message;
      },
    });
    this.active.set(key, { hash, promise });
    try { return await promise; }
    finally { this.active.delete(key); }
  }
}

export function replayMessage(userMessage: BotGroupMessage, pendingAsks: BotGroupPendingAskItem[]): SendResult {
  const meta = userMessage.meta ?? {};
  const receipt = { userMessage, pendingAsks, pendingAsk: !!pendingAsks.length, pendingAskCount: pendingAsks.length,
    pendingAskQuestion: pendingAsks.at(-1)?.question, deduped: true };
  if (meta.decisionId) {
    return { ...receipt, alreadyResolved: true, askStatus: "resolved", resolvedBySeq: userMessage.seq,
      decisionId: meta.decisionId, intentId: meta.intentId, receiptState: meta.receiptState };
  }
  return { ...receipt, routedBotIds: Array.isArray(meta.routedBotIds) ? meta.routedBotIds : [],
    routeReason: String(meta.routeReason ?? "claim"), steeredBotIds: Array.isArray(meta.steeredBotIds) ? meta.steeredBotIds : [],
    targetSource: meta.targetSource, routingTrace: meta.routingTrace };
}
