import assert from 'node:assert/strict'
import test from 'node:test'
import { HeadTailBuffer, truncateMiddle } from './text-truncation.js'

test('returns short text unchanged', () => {
  assert.equal(truncateMiddle('hello', 10), 'hello')
  assert.equal(truncateMiddle('hello', 5), 'hello')
})

test('keeps head and tail with a marker and stays within the budget', () => {
  const text = `ERROR: cause here\n${'x'.repeat(5000)}\nexit code 2`
  const out = truncateMiddle(text, 200)
  assert.ok(out.length <= 200, `length ${out.length}`)
  assert.ok(out.startsWith('ERROR: cause here'))
  assert.ok(out.endsWith('exit code 2'))
  const match = /…\[(\d+) chars truncated\]…/.exec(out)
  assert.ok(match)
  const kept = out.length - match[0].length - 2
  assert.equal(Number(match[1]) + kept, text.length)
})

test('headRatio biases the kept share', () => {
  const text = 'a'.repeat(1000) + 'b'.repeat(1000)
  const tailHeavy = truncateMiddle(text, 300, { headRatio: 0.1 })
  assert.ok(tailHeavy.length <= 300)
  assert.ok(tailHeavy.startsWith('a'))
  assert.ok(tailHeavy.endsWith('b'.repeat(200)))
})

test('tiny budgets fall back to a plain cut', () => {
  assert.equal(truncateMiddle('abcdefghijklmnopqrstuvwxyz'.repeat(4), 5), 'abcde')
  assert.equal(truncateMiddle('abc', -1), 'abc')
})

test('HeadTailBuffer matches truncateMiddle over the whole stream for any chunking', () => {
  const stream = `FATAL: first line names the cause\n${'0123456789'.repeat(700)}\nexit status 1`
  for (const max of [0, 10, 50, 200, 4096, 10_000]) {
    for (const chunkSize of [1, 7, 333, 5000]) {
      const buffer = new HeadTailBuffer(max)
      for (let i = 0; i < stream.length; i += chunkSize) buffer.append(stream.slice(i, i + chunkSize))
      assert.equal(buffer.text, truncateMiddle(stream, max), `max=${max} chunk=${chunkSize}`)
    }
  }
})

test('HeadTailBuffer keeps the first line and the real omitted count', () => {
  const buffer = new HeadTailBuffer(300)
  buffer.append('Error: cannot find module foo\n')
  for (let i = 0; i < 100; i++) buffer.append(`noise line ${i}\n`)
  buffer.append('exit code 2')
  const out = buffer.text
  assert.ok(out.length <= 300)
  assert.ok(out.startsWith('Error: cannot find module foo'))
  assert.ok(out.endsWith('exit code 2'))
  assert.match(out, /…\[\d+ chars truncated\]…/)
  assert.equal(String(buffer), out)
})
