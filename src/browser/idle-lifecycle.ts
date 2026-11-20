export const DEFAULT_BROWSER_IDLE_TIMEOUT_MS = 120_000;

export class BrowserIdleLifecycle {
  private activeOperations = 0;
  private idleTimer: NodeJS.Timeout | undefined;
  private closing: Promise<void> | undefined;

  constructor(
    private readonly idleTimeoutMs: number,
    private readonly closeBrowser: () => Promise<void>,
  ) {}

  async run<T>(operation: () => Promise<T>): Promise<T> {
    this.cancelIdleClose();
    if (this.closing) await this.closing;

    this.activeOperations += 1;
    try {
      return await operation();
    } finally {
      this.activeOperations -= 1;
      if (this.activeOperations === 0) this.scheduleIdleClose();
    }
  }

  async closeNow(): Promise<void> {
    this.cancelIdleClose();
    if (this.closing) await this.closing;
    await this.beginClose();
  }

  private scheduleIdleClose(): void {
    this.cancelIdleClose();
    if (this.idleTimeoutMs <= 0) return;

    this.idleTimer = setTimeout(() => {
      this.idleTimer = undefined;
      if (this.activeOperations === 0) {
        void this.beginClose().catch(() => {
          // Idle cleanup is best-effort. The next operation reopens from saved state.
        });
      }
    }, this.idleTimeoutMs);
    this.idleTimer.unref?.();
  }

  private cancelIdleClose(): void {
    if (this.idleTimer) clearTimeout(this.idleTimer);
    this.idleTimer = undefined;
  }

  private beginClose(): Promise<void> {
    if (!this.closing) {
      this.closing = this.closeBrowser().finally(() => {
        this.closing = undefined;
      });
    }
    return this.closing;
  }
}
