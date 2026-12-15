import assert from 'node:assert/strict'
import test from 'node:test'
import { createFrameThrottle, type FrameScheduler } from './frame-throttle'

function fakeFrames() {
  let nextHandle = 1
  const queue = new Map<number, () => void>()
  const scheduler: FrameScheduler = {
    request: (callback) => {
      const handle = nextHandle++
      queue.set(handle, callback)
      return handle
    },
    cancel: (handle) => {
      queue.delete(handle)
    },
  }
  const flush = () => {
    const callbacks = [...queue.values()]
    queue.clear()
    for (const callback of callbacks) callback()
  }
  return { scheduler, flush, pending: () => queue.size }
}

test('createFrameThrottle coalesces a burst of resize events into one call per frame', () => {
  const frames = fakeFrames()
  const calls: number[] = []
  const onResize = createFrameThrottle((width: number) => calls.push(width), frames.scheduler)

  for (let width = 1000; width < 1100; width += 1) onResize(width)
  assert.deepEqual(calls, [], 'no work may run synchronously inside the event')
  assert.equal(frames.pending(), 1, 'only one frame is scheduled per burst')

  frames.flush()
  assert.deepEqual(calls, [1099], 'the frame uses the latest arguments')

  onResize(1200)
  onResize(1201)
  frames.flush()
  assert.deepEqual(calls, [1099, 1201])
})

test('createFrameThrottle.cancel drops the pending frame', () => {
  const frames = fakeFrames()
  const calls: number[] = []
  const onResize = createFrameThrottle((width: number) => calls.push(width), frames.scheduler)
  onResize(1)
  onResize.cancel()
  frames.flush()
  assert.deepEqual(calls, [])
  assert.equal(frames.pending(), 0)
})
