export function abortLookup(): DOMException {
  return new DOMException("Lookup cancelled", "AbortError");
}

export function checkSignal(signal?: AbortSignal): void {
  if (signal?.aborted) throw abortLookup();
}

export class LookupCache<T> {
  private items = new Map<string, { value: T; expires: number }>();

  constructor(private readonly capacity = 256, private readonly ttl = 24 * 60 * 60 * 1000) {}

  get(key: string): { value: T } | undefined {
    const item = this.items.get(key);
    if (!item) return;
    this.items.delete(key);
    if (item.expires <= Date.now()) return;
    this.items.set(key, item);
    return item;
  }

  set(key: string, value: T): void {
    this.items.delete(key);
    this.items.set(key, { value, expires: Date.now() + this.ttl });
    if (this.items.size > this.capacity) this.items.delete(this.items.keys().next().value!);
  }

  clear(): void { this.items.clear(); }
}

/** Subscribers share a request; one closing card must not cancel another card. */
export class LookupRequests<T> {
  private tasks = new Map<string, { controller: AbortController; promise: Promise<T>; users: number }>();

  run(key: string, load: (signal: AbortSignal) => Promise<T>, signal?: AbortSignal): Promise<T> {
    checkSignal(signal);
    let task = this.tasks.get(key);
    if (!task) {
      const controller = new AbortController();
      const created = {
        controller, users: 0,
        promise: Promise.resolve().then(() => load(controller.signal)).finally(() => {
          if (this.tasks.get(key) === created) this.tasks.delete(key);
        })
      };
      task = created;
      this.tasks.set(key, task);
    }
    const shared = task;
    shared.users++;
    return new Promise<T>((resolve, reject) => {
      let settled = false;
      const finish = (action: () => void): void => {
        if (settled) return;
        settled = true;
        signal?.removeEventListener("abort", onAbort);
        shared.users--;
        action();
      };
      const onAbort = (): void => finish(() => {
        reject(abortLookup());
        if (shared.users === 0) {
          shared.controller.abort();
          if (this.tasks.get(key) === shared) this.tasks.delete(key);
        }
      });
      signal?.addEventListener("abort", onAbort, { once: true });
      shared.promise.then((value) => finish(() => resolve(value)), (error) => finish(() => reject(error)));
    });
  }
}
