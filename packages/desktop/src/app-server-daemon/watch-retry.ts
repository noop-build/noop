import type { AgentProtocolEvent } from '@noop-build/agent-runtime-contracts' with { 'resolution-mode': 'import' }

export type EventWatchInput = {
  threadId: string
  cursor?: string
  signal: AbortSignal
  onEvents(batch: { cursor: string; events: AgentProtocolEvent[] }): void
}

const MAX_CONSECUTIVE_FAILURES = 5

function sleep(ms: number, signal: AbortSignal): Promise<void> {
  return new Promise((resolve) => {
    const done = () => {
      clearTimeout(timer)
      signal.removeEventListener('abort', done)
      resolve()
    }
    const timer = setTimeout(done, ms)
    signal.addEventListener('abort', done, { once: true })
  })
}

/**
 * Runs `watch` and, when it rejects (a failed watch, e.g. the runtime's
 * ingress queue was full), watches again from the last delivered batch's
 * cursor after 1s, 2s, 4s, 8s. A watch that delivers a batch
 * resets the failure count: the stream worked, so the next failure is a new
 * one. Whether a watch merely started is not observable here, and one that
 * starts and fails before delivering anything must keep counting, or it would
 * retry forever. After 5 consecutive failures, or once `signal` aborts, the
 * last error is rethrown. A watch that resolves (the runtime restarted or
 * stopped, the daemon shut down, the connection closed) is returned as is.
 */
export async function watchWithRetry<T>(
  watch: (input: EventWatchInput) => Promise<T>,
  input: EventWatchInput,
  delay: (ms: number, signal: AbortSignal) => Promise<void> = sleep
): Promise<T> {
  let cursor = input.cursor
  let failures = 0
  for (;;) {
    try {
      return await watch({
        ...input,
        ...(cursor ? { cursor } : {}),
        onEvents: (batch) => {
          cursor = batch.cursor
          failures = 0
          input.onEvents(batch)
        },
      })
    } catch (error) {
      failures += 1
      if (input.signal.aborted || failures >= MAX_CONSECUTIVE_FAILURES) throw error
      await delay(1_000 * 2 ** (failures - 1), input.signal)
      if (input.signal.aborted) throw error
    }
  }
}
