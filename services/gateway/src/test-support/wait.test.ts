/** 等待真实状态变化，避免把磁盘和调度耗时当成业务时限。 */
export async function waitForTestState(ready: () => boolean): Promise<void> {
  const deadline = Date.now() + 5000;
  while (!ready()) {
    if (Date.now() >= deadline) throw new Error("等待测试状态超时");
    await new Promise(resolve => setTimeout(resolve, 10));
  }
}
