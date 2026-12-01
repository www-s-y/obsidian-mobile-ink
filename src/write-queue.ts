export type WriteState = "saved" | "saving" | "error";

/** Owns failed snapshots independently of the view that produced them. */
export class WriteQueue<T> {
  private latest: { value: T } | null = null;
  private running: Promise<void> | null = null;
  private retryTimer: ReturnType<typeof setTimeout> | null = null;
  private failures = 0;
  private disposed = false;
  state: WriteState = "saved";

  constructor(
    private readonly write: (value: T) => Promise<void>,
    private readonly changed: () => void = () => {}
  ) {}

  get pending(): T | null {
    return this.latest?.value ?? null;
  }

  submit(value: T): Promise<void> {
    this.latest = { value };
    return this.flush();
  }

  flush(): Promise<void> {
    if (this.running) return this.running;
    if (!this.latest) return Promise.resolve();
    if (this.retryTimer) clearTimeout(this.retryTimer);
    this.retryTimer = null;
    this.state = "saving";
    this.changed();
    this.running = this.drain().finally(() => { this.running = null; });
    return this.running;
  }

  private async drain(): Promise<void> {
    try {
      while (this.latest) {
        const snapshot = this.latest;
        await this.write(snapshot.value);
        if (this.latest === snapshot) this.latest = null;
      }
      this.failures = 0;
      this.state = "saved";
    } catch (error) {
      this.state = "error";
      this.failures++;
      if (!this.disposed) {
        this.retryTimer = setTimeout(() => {
          this.retryTimer = null;
          void this.flush().catch((retryError) => {
            console.error("[mobile-ink] annotation retry failed", retryError);
          });
        }, Math.min(30_000, 3000 * this.failures));
      }
      throw error;
    } finally {
      this.changed();
    }
  }

  dispose(): void {
    this.disposed = true;
    if (this.retryTimer) clearTimeout(this.retryTimer);
    this.retryTimer = null;
  }
}
