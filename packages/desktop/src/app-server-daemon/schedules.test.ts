import assert from 'node:assert/strict'
import { mkdtemp, rm } from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'
import test from 'node:test'
import { DailyMessages } from './schedules'

test('daily messages start and steer the same chat, or wait for a harness without steering', async t => {
  const root = await mkdtemp(path.join(os.tmpdir(), 'noop-schedules-'))
  t.after(() => rm(root, { recursive: true, force: true }))
  const calls: Array<{ method: string; params: Record<string, unknown> }> = []
  let busy = false
  const open = () => new DailyMessages(root, async (method, params) => {
    if (method === 'thread/read') return {
      thread: {
        status: { state: busy ? 'active' : 'idle' },
        capabilities: { acceptsDirectInput: true, canSteer: params.threadId === 'coach' },
        turns: { data: busy ? [{ turnId: 'review', status: 'inProgress' }] : [] },
      },
    }
    calls.push({ method, params })
    return { accepted: true }
  }, async () => false)
  const schedules = open()
  await schedules.save({ threadId: 'coach', time: '10:00', text: 'Review training', enabled: true, effort: 'xhigh' })
  await schedules.save({ threadId: 'coach', time: '16:00', text: 'Stop training', enabled: true })
  await schedules.save({ threadId: 'report', time: '16:00', text: 'Summarize results', enabled: true })
  await schedules.tick(new Date(2026, 11, 5, 9, 59))
  assert.equal(calls.length, 0)
  await schedules.tick(new Date(2026, 11, 5, 10))
  const resumed = open()
  await resumed.load()
  await resumed.tick(new Date(2026, 11, 5, 10, 0, 15))
  assert.deepEqual(calls[0].params.options, { reasoningEffort: 'xhigh' })
  busy = true
  await resumed.tick(new Date(2026, 11, 5, 16))
  assert.equal(resumed.list().find(row => row.threadId === 'report')?.last?.status, 'waiting')
  assert.equal(calls[1].params.turnId, 'review')
  assert.deepEqual(calls[1].params.input, { schemaVersion: '1', parts: [{ type: 'text', text: 'Stop training' }] })
  busy = false
  await resumed.tick(new Date(2026, 11, 5, 16, 1))
  await resumed.tick(new Date(2026, 11, 6, 10))
  assert.deepEqual(calls.map(({ method, params }) => [method, params.threadId]), [
    ['turn/start', 'coach'], ['turn/steer', 'coach'], ['turn/start', 'report'], ['turn/start', 'coach'],
  ])
})
