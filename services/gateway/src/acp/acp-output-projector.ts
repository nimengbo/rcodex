import type { SessionUpdate, ToolCallUpdate } from "@agentclientprotocol/sdk";
import { truncateUtf8Text } from "../agent-runtime-sanitize.js";
import {
  createAcpError,
  type AcpAgentProfile,
  type AcpOutputEvent,
  type AcpTurnToolInterceptor,
} from "./acp-profile.js";
import { AcpProgressProjector } from "./acp-progress-projector.js";
import { projectAcpTool, updateAcpTool, type AcpToolState } from "./acp-tool-projector.js";

export const MAX_ACP_TURN_BYTES = 32 * 1024 * 1024;
export const MAX_ACP_TURN_UPDATES = 8192;

const CALLBACK_HEAD = "The following is a <SYSTEM_MESSAGE> not actually sent by the user.";
const CALLBACK_END = "</SYSTEM_MESSAGE>";

// 返回已匹配的长度。0 表示失配，-1 表示仍可能是跨片的回调头。
function callbackHeadLength(text: string, start: number): number {
  let pos = start;
  if (text[pos] === "u") {
    if (!text.startsWith("user", pos)) return "user".startsWith(text.slice(pos, pos + 4)) ? -1 : 0;
    pos += 4;
    while (pos < text.length && /\s/.test(text[pos]!)) pos++;
    if (pos === text.length) return -1;
    if (text[pos - 1] !== "\n") return 0;
  }
  if (text.startsWith(CALLBACK_HEAD, pos)) return pos - start + CALLBACK_HEAD.length;
  return text.length - pos < CALLBACK_HEAD.length && CALLBACK_HEAD.startsWith(text.slice(pos)) ? -1 : 0;
}

/** 每轮一份。仅暂存尚未判定的尾缀，已确认的回调正文直接丢弃。 */
class AntigravityMessageFilter {
  private pending = "";
  private waitingAfterUser = false;
  private hidden = false;
  private marker = "";
  private run = 0;
  private indent = 0;
  private escaped = false;
  private fence?: { marker: string; width: number };
  private closing = false;
  private ticks = 0;

  // 分隔符本身立即透传，跨片只记录长度。行内反引号必须等长，围栏允许更长的结束行。
  private endRun(): void {
    if (this.fence) {
      this.closing = this.indent <= 3 && this.marker === this.fence.marker && this.run >= this.fence.width;
    } else if (this.ticks) {
      if (this.marker === "`" && this.run === this.ticks) this.ticks = 0;
    } else if (this.indent <= 3 && this.run >= 3) {
      this.fence = { marker: this.marker, width: this.run };
    } else if (this.marker === "`") {
      this.ticks = this.run;
    }
    this.indent = 4;
    this.run = 0;
  }

  push(chunk: string): string {
    // user 后的空白可跨任意多个分片，避免每次重新扫描整个空白串。
    if (this.waitingAfterUser && !/\S/.test(chunk)) {
      this.pending += chunk;
      return "";
    }
    const text = this.pending + chunk;
    this.pending = "";
    this.waitingAfterUser = false;
    let visible = "";
    let start = 0;
    for (let i = 0; i < text.length; ) {
      if (this.hidden) {
        const end = text.indexOf(CALLBACK_END, i);
        if (end < 0) {
          const tail = text.lastIndexOf("<");
          if (tail >= i && CALLBACK_END.startsWith(text.slice(tail))) this.pending = text.slice(tail);
          return visible;
        }
        this.hidden = false;
        i = end + CALLBACK_END.length;
        start = i;
        continue;
      }

      const char = text[i]!;
      // UTF-16 代理对也可能被上游切开，避免增量编码为两个替换字符。
      if (i === text.length - 1 && /[\uD800-\uDBFF]/.test(char)) {
        this.pending = char;
        return visible + text.slice(start, i);
      }
      if (this.run && char !== this.marker) this.endRun();
      if (!this.fence && !this.ticks && (char === "u" || char === "T")) {
        const length = callbackHeadLength(text, i);
        if (length !== 0) {
          visible += text.slice(start, i);
          if (length < 0) {
            this.pending = text.slice(i);
            this.waitingAfterUser = /^user\s*$/.test(this.pending);
            return visible;
          }
          this.hidden = true;
          i += length;
          continue;
        }
      }

      if ((char === "`" || char === "~") && !this.escaped) {
        this.marker = char;
        this.run++;
      } else if (char === "\n") {
        if (this.closing) this.fence = undefined;
        this.closing = false;
        this.indent = 0;
      } else {
        if (char !== " " && char !== "\t" && char !== "\r") this.closing = false;
        this.indent = char === " " ? this.indent + 1 : 4;
      }
      this.escaped = !this.fence && !this.ticks && !this.escaped && char === "\\";
      i++;
    }
    return this.hidden ? visible : visible + text.slice(start);
  }

  flush(): string {
    // 工具/思考可切断一条消息，不能提前解除本轮已确认的回调屏蔽。
    if (this.hidden) return "";
    const tail = this.pending;
    this.pending = "";
    this.waitingAfterUser = false;
    this.fence = undefined;
    this.run = this.indent = this.ticks = 0;
    this.escaped = this.closing = false;
    return tail;
  }
}

/**
 * 通用 ACP 单轮输出投影状态机。
 * 统一负责单轮流量上限（8192 条 / 32 MB）、UTF-8 安全流式分块、思考/正文/工具落盘与扩展元工具拦截。
 */
export class AcpOutputProjector {
  private count = 0;
  private bytes = 0;
  private messageIndex = 0;
  private text: string[] = [];
  private readonly messageFilter?: AntigravityMessageFilter;
  private reasoning: string[] = [];
  private reasoningIndex = 0;
  private readonly tools = new Map<string, AcpToolState>();
  private readonly toolInterceptor?: AcpTurnToolInterceptor;
  private readonly progress: AcpProgressProjector;

  constructor(
    private readonly profile: AcpAgentProfile,
    private readonly turnId: string,
    private readonly send: (event: AcpOutputEvent) => void,
  ) {
    if (profile.provider === "antigravity") this.messageFilter = new AntigravityMessageFilter();
    this.toolInterceptor = profile.hooks?.createToolInterceptor?.();
    this.progress = new AcpProgressProjector(profile, turnId, send);
  }

  update(update: SessionUpdate): void {
    // 按本次输入计费，状态更新不重复计算已经保存的全文；单轮累计放宽至 32 MB，避免多文件大 Diff 误杀正常编码轮次。
    if (
      ++this.count > MAX_ACP_TURN_UPDATES
      || (this.bytes += Buffer.byteLength(JSON.stringify(update))) > MAX_ACP_TURN_BYTES
    ) {
      throw createAcpError(this.profile, "limit");
    }

    if (update.sessionUpdate === "agent_thought_chunk" && update.content.type === "text") {
      this.flushText();
      this.reasoning.push(update.content.text);
      this.stream("item/reasoning/textDelta", `${this.turnId}:reasoning:${this.reasoningIndex}`, update.content.text);
      return;
    }
    if (update.sessionUpdate === "agent_message_chunk" && update.content.type === "text") {
      this.flushReasoning("completed");
      if (!update.content.text) return;
      this.appendText(this.messageFilter?.push(update.content.text) ?? update.content.text);
      return;
    }
    if (update.sessionUpdate === "tool_call" || update.sessionUpdate === "tool_call_update") {
      this.flushText();
      this.flushReasoning("completed");
      this.updateTool(update);
      return;
    }
    this.progress.update(update);
  }

  permissionTool(update: ToolCallUpdate): { title: string; kind: string; command?: string } {
    if ((this.bytes += Buffer.byteLength(JSON.stringify(update))) > MAX_ACP_TURN_BYTES) {
      throw createAcpError(this.profile, "limit");
    }
    const state = updateAcpTool(this.profile, update, this.tools.get(update.toolCallId));
    if (update.toolCallId && update.toolCallId.length <= 512) {
      this.tools.set(update.toolCallId, state);
    }
    return { title: state.title, kind: state.kind, command: state.command };
  }

  finish(status: "completed" | "failed" | "cancelled"): void {
    this.flushText();
    this.flushReasoning(status);
    for (const [id, state] of this.tools) {
      if (state.status === "completed" || state.status === "failed") continue;
      this.sendTool(id, { ...state, status: status === "completed" ? "failed" : status }, "item/completed");
    }
    this.tools.clear();
    this.toolInterceptor?.reset();
    this.progress.finish();
  }

  private get messageId(): string {
    return `${this.turnId}:message:${this.messageIndex}`;
  }

  private stream(eventType: string, itemId: string, text: string): void {
    // 只分块当前增量，不反复拼接累计正文；终态预览上限不限制实时输出。
    const bytes = Buffer.from(text);
    for (let offset = 0; offset < bytes.length; ) {
      let end = Math.min(offset + 12_000, bytes.length);
      while (end < bytes.length && (bytes[end]! & 0xc0) === 0x80) end--;
      this.emit(eventType, { itemId }, bytes.subarray(offset, end).toString());
      offset = end;
    }
  }

  private appendText(text: string): void {
    if (!text) return;
    this.text.push(text);
    this.stream("item/agentMessage/delta", this.messageId, text);
  }

  private flushText(): void {
    if (this.messageFilter) this.appendText(this.messageFilter.flush());
    if (!this.text.length) return;
    const full = this.text.join("");
    const preview = truncateUtf8Text(full, 12_000);
    this.emit(
      "item/completed",
      {
        item: {
          id: this.messageId,
          type: "agentMessage",
          text: preview.text,
          ...(preview.truncated ? { textTruncated: true } : {}),
        },
      },
      "",
      preview.truncated ? full : undefined,
    );
    this.messageIndex++;
    this.text = [];
  }

  private flushReasoning(status: string): void {
    if (!this.reasoning.length) return;
    const full = this.reasoning.join("");
    const preview = truncateUtf8Text(full, 12_000);
    this.emit(
      "item/reasoning/completed",
      {
        itemId: `${this.turnId}:reasoning:${this.reasoningIndex++}`,
        text: preview.text,
        status,
        textTruncated: preview.truncated,
      },
      "",
      preview.truncated ? full : undefined,
    );
    this.reasoning = [];
  }

  private updateTool(update: ToolCallUpdate): void {
    if (!update.toolCallId || update.toolCallId.length > 512) return;
    if (
      this.toolInterceptor?.intercept(update, (eventType, fields, chunk, fullText) =>
        this.emit(eventType, fields, chunk, fullText),
      )
    ) {
      return;
    }
    const previous = this.tools.get(update.toolCallId);
    const state = updateAcpTool(this.profile, update, previous);
    this.tools.set(update.toolCallId, state);
    this.sendTool(
      update.toolCallId,
      state,
      state.status === "completed" || state.status === "failed"
        ? "item/completed"
        : previous
          ? "item/updated"
          : "item/started",
    );
  }

  private sendTool(id: string, state: AcpToolState, eventType: string): void {
    const { item, fullFields } = projectAcpTool(`${this.turnId}:tool:${id}`, state);
    this.send({
      eventType,
      chunk: "",
      jsonPayload: {
        sourceProtocol: "acp",
        sourceProvider: this.profile.provider,
        turnId: this.turnId,
        item,
      },
      fullFields,
    });
  }

  private emit(
    eventType: string,
    fields: Record<string, unknown>,
    chunk = "",
    fullText?: string,
  ): void {
    this.send({
      eventType,
      chunk,
      jsonPayload: {
        sourceProtocol: "acp",
        sourceProvider: this.profile.provider,
        turnId: this.turnId,
        ...fields,
      },
      ...(fullText === undefined ? {} : { fullText }),
    });
  }
}
