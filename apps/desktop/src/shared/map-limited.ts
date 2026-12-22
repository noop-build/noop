// The app-server handles requests one at a time behind a bounded queue shared
// by every client, so reading every thread at once overflows it when there are
// many threads. A few reads in flight keep the queue busy without filling it.
export const THREAD_READ_CONCURRENCY = 4

/** Like Promise.all(items.map(fn)), with at most `limit` calls in flight. */
export async function mapLimited<T, R>(
  items: readonly T[],
  limit: number,
  fn: (item: T) => Promise<R>
): Promise<R[]> {
  const results: R[] = new Array(items.length)
  let next = 0
  const worker = async () => {
    while (next < items.length) {
      const index = next++
      results[index] = await fn(items[index])
    }
  }
  await Promise.all(Array.from({ length: limit }, worker))
  return results
}
