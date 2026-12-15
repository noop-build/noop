import assert from 'node:assert/strict'
import { spawn } from 'node:child_process'
import test from 'node:test'
import { CodexJsonlClient } from './jsonl-client.js'

test('a notification burst pauses stdout and preserves every event', { timeout: 5_000 }, async () => {
  const child = spawn(process.execPath, ['-e', `
    for (let index = 0; index < 160; index++) {
      process.stdout.write(JSON.stringify({ method: 'event', params: { index } }) + '\\n');
    }
    process.stdin.setEncoding('utf8');
    process.stdin.on('data', frame => {
      process.stdout.write(JSON.stringify({ id: JSON.parse(frame).id, result: { ok: true } }) + '\\n');
    });
  `], { stdio: ['pipe', 'pipe', 'pipe'] })
  const client = new CodexJsonlClient(child, {
    pendingCapacity: 4, notificationCapacity: 4, requestTimeoutMs: 2_000,
  })
  try {
    const received: number[] = []
    for await (const notification of client.notifications()) {
      received.push((notification.params as { index: number }).index)
      if (received.length === 160) break
    }
    assert.deepEqual(received, Array.from({ length: 160 }, (_, index) => index))
    assert.deepEqual((await client.request('ping', {})).result, { ok: true })
  } finally {
    client.close()
    child.kill()
  }
})

test('a large Codex tool response leaves the transport usable', async () => {
  const child = spawn(process.execPath, ['-e', `
    const lines = require('readline').createInterface({ input: process.stdin });
    lines.on('line', line => {
      const {id, method} = JSON.parse(line);
      const result = method === 'large' ? 'x'.repeat(2 * 1024 * 1024) : 'ok';
      process.stdout.write(JSON.stringify({ id, result }) + '\\n');
    });
  `], { stdio: ['pipe', 'pipe', 'pipe'] })
  const client = new CodexJsonlClient(child, { pendingCapacity: 4, requestTimeoutMs: 5000 })
  try {
    assert.equal(String((await client.request('large', {})).result).length, 2 * 1024 * 1024)
    assert.equal((await client.request('next', {})).result, 'ok')
  } finally {
    client.close()
    child.kill()
  }
})
