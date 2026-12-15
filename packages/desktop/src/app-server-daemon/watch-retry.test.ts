import assert from 'node:assert/strict'
import test from 'node:test'
import { watchWithRetry, type EventWatchInput } from './watch-retry'

function recordDelays() {
  const delays: number[] = []
  return { delays, delay: async (ms: number) => void delays.push(ms) }
}

test('a failed watch resumes from the last delivered cursor', async () => {
  const cursors: Array<string | undefined> = []
  const received: string[] = []
  const { delays, delay } = recordDelays()
  const outcome = await watchWithRetry(
    async (input: EventWatchInput) => {
      cursors.push(input.cursor)
      if (cursors.length === 1) {
        input.onEvents({ cursor: '5', events: [] })
        throw new Error('ingress queue overloaded')
      }
      input.onEvents({ cursor: '7', events: [] })
      return 'runtime-restarted' as const
    },
    { threadId: 't', cursor: '2', signal: new AbortController().signal, onEvents: (batch) => received.push(batch.cursor) },
    delay
  )
  assert.equal(outcome, 'runtime-restarted')
  assert.deepEqual(cursors, ['2', '5'])
  assert.deepEqual(received, ['5', '7'])
  assert.deepEqual(delays, [1_000])
})

test('a normal end is returned without retrying', async () => {
  let calls = 0
  const { delays, delay } = recordDelays()
  const outcome = await watchWithRetry(
    async () => {
      calls += 1
      return 'runtime-stopped' as const
    },
    { threadId: 't', signal: new AbortController().signal, onEvents: () => undefined },
    delay
  )
  assert.equal(outcome, 'runtime-stopped')
  assert.equal(calls, 1)
  assert.deepEqual(delays, [])
})

test('gives up after 5 consecutive failures', async () => {
  let calls = 0
  const { delays, delay } = recordDelays()
  await assert.rejects(
    watchWithRetry(
      async () => {
        calls += 1
        throw new Error(`failure ${calls}`)
      },
      { threadId: 't', signal: new AbortController().signal, onEvents: () => undefined },
      delay
    ),
    /failure 5/
  )
  assert.equal(calls, 5)
  assert.deepEqual(delays, [1_000, 2_000, 4_000, 8_000])
})

test('abort during backoff stops without another watch', async () => {
  const controller = new AbortController()
  let calls = 0
  await assert.rejects(
    watchWithRetry(
      async () => {
        calls += 1
        throw new Error('failed')
      },
      { threadId: 't', signal: controller.signal, onEvents: () => undefined },
      async () => controller.abort()
    ),
    /failed/
  )
  assert.equal(calls, 1)
})
