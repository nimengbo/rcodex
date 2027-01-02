export type GatewayTerminationSignal = "SIGINT" | "SIGTERM";

interface GracefulSignalForwarderOptions {
  detach: () => void;
  beforeForward: () => Promise<void> | void;
  forward: (signal: GatewayTerminationSignal) => void;
  onError?: (error: unknown) => void;
}

export interface GatewayShutdownTaskOptions {
  stopRelay: () => Promise<void>;
  stopBackgroundWorkers: () => void;
  stopChannelPlugins: () => Promise<void>;
  flushSessions: () => Promise<void>;
  closePersistence?: () => Promise<void>;
}

export function createGatewayShutdownTask(
  options: GatewayShutdownTaskOptions,
): () => Promise<void> {
  return async () => {
    try {
      await options.stopRelay();
      options.stopBackgroundWorkers();
      await options.stopChannelPlugins();
      await options.flushSessions();
    } finally {
      await options.closePersistence?.();
    }
  };
}

export function createGracefulSignalForwarder(
  options: GracefulSignalForwarderOptions,
): (signal: GatewayTerminationSignal) => void {
  let forwarding = false;
  return (signal) => {
    if (forwarding) {
      return;
    }
    forwarding = true;
    options.detach();

    let flushTask: Promise<void>;
    try {
      flushTask = Promise.resolve(options.beforeForward());
    } catch (error) {
      flushTask = Promise.reject(error);
    }
    void flushTask
      .catch((error) => {
        try {
          options.onError?.(error);
        } catch {
          // 退出错误日志不能阻止信号继续转发。
        }
      })
      .finally(() => options.forward(signal));
  };
}
