// Concurrency for independent work: the setting LRA_PARALLEL and a small ordered pool.
// Everything is single-threaded JS, so event emission (appendFileSync), note allocation (addNote) and the section cache
// write are synchronous and cannot interleave; what can interleave are the awaits in between, which this module keeps
// deterministic: results come back in input order whatever the completion order, and one failure stops the others.

export const DEFAULT_PARALLEL = 2;
export const MAX_PARALLEL = 4;

/** LRA_PARALLEL (env, or lra.config in managed mode): concurrent LLM lanes, clamped to 1..4, default 2. 1 = fully sequential. Read on every call. */
export function parallelism(env: Record<string, string | undefined> = process.env): number {
  const raw = env.LRA_PARALLEL;
  if (raw === undefined || raw.trim() === '') return DEFAULT_PARALLEL;
  const n = Math.floor(Number(raw));
  return Number.isFinite(n) ? Math.min(MAX_PARALLEL, Math.max(1, n)) : DEFAULT_PARALLEL;
}

/**
 * Runs `fn` over `items` with at most `limit` in flight. Items start in input order; the result array is in input order.
 * With limit 1 this is a plain sequential loop. On the first error no further item is started, `onError` is called once
 * (so the caller can cancel in-flight work of the other lanes), every lane that is already running is awaited (nothing is
 * left orphaned) and then the FIRST error is thrown.
 */
export async function mapPool<T, R>(items: readonly T[], limit: number, fn: (item: T, index: number) => Promise<R>, onError?: (e: unknown) => void): Promise<R[]> {
  const results: R[] = new Array(items.length);
  let next = 0;
  let failed = false;
  let firstError: unknown;
  const worker = async (): Promise<void> => {
    while (!failed && next < items.length) {
      const i = next++;
      try {
        results[i] = await fn(items[i], i);
      } catch (e) {
        if (!failed) {
          failed = true;
          firstError = e;
          try {
            onError?.(e);
          } catch {
            /* a broken cancel hook must not hide the error */
          }
        }
      }
    }
  };
  const lanes = Math.max(1, Math.min(Math.floor(limit) || 1, items.length));
  await Promise.all(Array.from({ length: lanes }, worker));
  if (failed) throw firstError;
  return results;
}
