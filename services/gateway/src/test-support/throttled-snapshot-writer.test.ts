import { CoalescedJsonWriter } from "../coalesced-json-writer.js";

export interface ThrottledSnapshotWriterOptions<T> {
  filePath: string;
  /** 两次落盘的最小间隔；期间的多次 markDirty 只在到期时取一次最新快照。 */
  intervalMs: number;
  label: string;
  serialize?: (value: T) => string;
  setTimer?: (callback: () => void, delayMs: number) => { unref?: () => void };
  clearTimer?: (timer: unknown) => void;
  writer?: { enqueue(value: T): void; flush(): Promise<void> };
}

/**
 * 高频变更的 JSON 快照写入器。
 *
 * 用量账本等数据在每条带 token 的时间线事件上都会变化，若每次都同步 `toSnapshot()` +
 * `JSON.stringify` + `writeFileSync`，活跃会话会持续阻塞主线程。这里只记录“脏”标记和取快照的
 * getter，按 intervalMs 节流后才真正生成快照，再交给 CoalescedJsonWriter 异步原子写入。
 * 进程退出前必须调用 flush()，把最后一个窗口内的变更写盘。
 */
export class ThrottledSnapshotWriter<T> {
  private readonly writer: { enqueue(value: T): void; flush(): Promise<void> };
  private readonly setTimer: NonNullable<ThrottledSnapshotWriterOptions<T>["setTimer"]>;
  private readonly clearTimer: NonNullable<ThrottledSnapshotWriterOptions<T>["clearTimer"]>;
  private pendingGetter?: () => T;
  private timer?: unknown;

  constructor(private readonly options: ThrottledSnapshotWriterOptions<T>) {
    this.writer = options.writer ?? new CoalescedJsonWriter<T>({
      filePath: options.filePath,
      serialize: options.serialize ?? ((value) => JSON.stringify(value, null, 2)),
      onError: (error) => {
        console.error(
          `[gateway] ${options.label} 异步写入失败:`,
          error instanceof Error ? error.message : String(error),
        );
      },
    });
    this.setTimer = options.setTimer ?? ((callback, delayMs) => setTimeout(callback, delayMs));
    this.clearTimer = options.clearTimer ?? ((timer) => clearTimeout(timer as NodeJS.Timeout));
  }

  markDirty(getSnapshot: () => T): void {
    this.pendingGetter = getSnapshot;
    if (this.timer !== undefined) {
      return;
    }
    const timer = this.setTimer(() => {
      this.timer = undefined;
      this.commitPending();
    }, this.options.intervalMs);
    // 节流定时器不应阻止进程退出；退出路径由 flush() 负责补写。
    timer.unref?.();
    this.timer = timer;
  }

  async flush(): Promise<void> {
    if (this.timer !== undefined) {
      this.clearTimer(this.timer);
      this.timer = undefined;
    }
    this.commitPending();
    await this.writer.flush();
  }

  private commitPending(): void {
    const getter = this.pendingGetter;
    if (!getter) {
      return;
    }
    this.pendingGetter = undefined;
    this.writer.enqueue(getter());
  }
}
