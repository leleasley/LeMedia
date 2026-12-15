/**
 * Small async helpers used to keep background/optional work from competing with the request a
 * user is waiting on.
 */

/**
 * Runs tasks strictly one at a time, deduped by key. Used for best-effort cache hydration: a
 * burst of 20+ parallel outbound calls trips upstream burst queues (TMDB slows extra concurrent
 * requests to 0.6–5 s waves), which then delays the next user request behind them.
 */
export class KeyedSerialQueue {
  private readonly queued = new Set<string>();
  private readonly tasks: Array<{ key: string; run: () => Promise<unknown> }> = [];
  private working = false;
  private idleWaiters: Array<() => void> = [];

  constructor(private readonly maxPending = 200) {}

  /** Queue `run` under `key`. Returns false when the same key is already queued/running or the
   *  queue is full — background hydration can simply try again on a later request. */
  enqueue(key: string, run: () => Promise<unknown>): boolean {
    if (this.queued.has(key) || this.tasks.length >= this.maxPending) return false;
    this.queued.add(key);
    this.tasks.push({ key, run });
    void this.drain();
    return true;
  }

  get pending(): number {
    return this.tasks.length;
  }

  /** Resolves when every queued task has finished (for tests). */
  whenIdle(): Promise<void> {
    if (!this.working && this.tasks.length === 0) return Promise.resolve();
    return new Promise((resolve) => this.idleWaiters.push(resolve));
  }

  private async drain(): Promise<void> {
    if (this.working) return;
    this.working = true;
    while (this.tasks.length > 0) {
      const task = this.tasks.shift()!;
      try {
        await task.run();
      } catch {
        /* background work — failures are swallowed */
      }
      this.queued.delete(task.key);
    }
    this.working = false;
    const waiters = this.idleWaiters;
    this.idleWaiters = [];
    for (const resolve of waiters) resolve();
  }
}

/**
 * Resolve with the promise's value, or `null` once `ms` elapses (or it rejects). The underlying
 * promise keeps its own rejection handler, so a late failure never becomes an unhandled
 * rejection. Used to time-box optional enrichment on interactive endpoints.
 */
export function waitAtMost<T>(promise: Promise<T>, ms: number): Promise<T | null> {
  if (ms <= 0) {
    promise.catch(() => {});
    return Promise.resolve(null);
  }
  return new Promise<T | null>((resolve) => {
    let done = false;
    const timer = setTimeout(() => {
      if (done) return;
      done = true;
      resolve(null);
    }, ms);
    timer.unref?.();
    const finish = (value: T | null) => {
      if (done) return;
      done = true;
      clearTimeout(timer);
      resolve(value);
    };
    promise.then((value) => finish(value), () => finish(null));
  });
}
