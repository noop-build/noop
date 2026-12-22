import assert from 'node:assert/strict'
import test from 'node:test'
import { checkComposerFiles, fileMatchesAccept } from './composer-files'

const file = (name: string, type: string, size = 10) => ({ name, type, size })

test('fileMatchesAccept matches extensions, wildcards and exact types', () => {
  assert.equal(fileMatchesAccept(file('scan.PDF', ''), '.pdf'), true)
  assert.equal(fileMatchesAccept(file('a.png', 'image/png'), 'image/*'), true)
  assert.equal(fileMatchesAccept(file('a.pdf', 'application/pdf'), 'image/*, application/pdf'), true)
  assert.equal(fileMatchesAccept(file('a.txt', 'text/plain'), 'image/*,.pdf'), false)
  assert.equal(fileMatchesAccept(file('a.txt', 'text/plain'), undefined), true)
})

test('checkComposerFiles rejects by type, then size, then count', () => {
  const doc = file('notes.txt', 'text/plain')
  const big = file('big.png', 'image/png', 5000)
  const a = file('a.png', 'image/png')
  const b = file('b.png', 'image/png')
  const result = checkComposerFiles([doc, big, a, b], {
    accept: 'image/*',
    maxFileBytes: 1000,
    maxFiles: 2,
    attachedCount: 1,
  })
  assert.deepEqual(result.accepted, [a])
  assert.deepEqual(result.rejected, [
    { reason: 'type', files: [doc] },
    { reason: 'size', files: [big] },
    { reason: 'count', files: [b] },
  ])
})

test('checkComposerFiles takes everything without limits', () => {
  const files = [file('a.png', 'image/png'), file('b.bin', '')]
  assert.deepEqual(checkComposerFiles(files, { attachedCount: 0 }), { accepted: files, rejected: [] })
})
