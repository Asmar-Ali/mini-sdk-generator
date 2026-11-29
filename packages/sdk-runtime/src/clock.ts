/** Time is injectable so that retry, deadline and token tests are deterministic. */
export interface Clock {
  /** Monotonic milliseconds, for durations and deadlines. */
  now(): number;
  /** Milliseconds since the Unix epoch, for event timestamps and HTTP dates. */
  epochMs(): number;
  setTimeout(callback: () => void, ms: number): unknown;
  clearTimeout(handle: unknown): void;
}

export const systemClock: Clock = {
  now: () => performance.now(),
  epochMs: () => Date.now(),
  setTimeout: (callback, ms) => globalThis.setTimeout(callback, ms),
  clearTimeout: (handle) => globalThis.clearTimeout(handle as ReturnType<typeof globalThis.setTimeout>),
};

/**
 * Waits for `promise`, but gives up when the caller aborts (rejects with their reason)
 * or after `ms` (rejects with `onTimeout()`). The promise itself keeps running.
 */
export function waitFor<T>(
  promise: Promise<T>,
  { clock, ms, onTimeout, signal }: { clock: Clock; ms: number; onTimeout: () => unknown; signal?: AbortSignal | undefined },
): Promise<T> {
  return new Promise<T>((resolve, reject) => {
    const finish = (settle: () => void) => {
      clock.clearTimeout(timer);
      signal?.removeEventListener("abort", onAbort);
      settle();
    };
    const onAbort = () => finish(() => reject(signal!.reason));
    const timer = clock.setTimeout(() => finish(() => reject(onTimeout())), ms);
    signal?.addEventListener("abort", onAbort, { once: true });
    promise.then(
      (value) => finish(() => resolve(value)),
      (error: unknown) => finish(() => reject(error)),
    );
    if (signal?.aborted) onAbort();
  });
}

/** A backoff wait that ends immediately if the caller aborts. */
export function sleep(clock: Clock, ms: number, signal?: AbortSignal): Promise<void> {
  // The timeout is the successful outcome here, so the awaited promise never settles by itself.
  const done = Symbol("done");
  return waitFor<never>(new Promise<never>(() => {}), { clock, ms, signal, onTimeout: () => done }).catch((reason: unknown) => {
    if (reason !== done) throw reason;
  });
}
