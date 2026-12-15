import assert from 'node:assert/strict'
import { chmod, mkdtemp, rm, writeFile } from 'node:fs/promises'
import { createHash } from 'node:crypto'
import os from 'node:os'
import path from 'node:path'
import test from 'node:test'
import { ClaudeDriverError } from './errors.ts'
import { verifyClaudeBinary } from './binary.ts'

test('verifyClaudeBinary accepts a matching, executable binary', async () => {
  const dir = await mkdtemp(path.join(os.tmpdir(), 'claude-binary-'))
  try {
    const binaryPath = path.join(dir, 'claude')
    await writeFile(binaryPath, '#!/bin/sh\necho fake-claude\n')
    await chmod(binaryPath, 0o755)
    const digest = createHash('sha256')
      .update('#!/bin/sh\necho fake-claude\n')
      .digest('hex')
    const result = await verifyClaudeBinary(binaryPath, digest)
    assert.equal(result.path, binaryPath)
    assert.equal(result.sha256, digest)
  } finally {
    await rm(dir, { recursive: true, force: true })
  }
})

test('verifyClaudeBinary rejects a digest mismatch', async () => {
  const dir = await mkdtemp(path.join(os.tmpdir(), 'claude-binary-'))
  try {
    const binaryPath = path.join(dir, 'claude')
    await writeFile(binaryPath, 'not-the-expected-content')
    await chmod(binaryPath, 0o755)
    await assert.rejects(
      verifyClaudeBinary(binaryPath, 'x'.repeat(64)),
      (error: unknown) =>
        error instanceof ClaudeDriverError && error.code === 'binary_digest_mismatch'
    )
  } finally {
    await rm(dir, { recursive: true, force: true })
  }
})

test('verifyClaudeBinary rejects a non-executable path', async () => {
  const dir = await mkdtemp(path.join(os.tmpdir(), 'claude-binary-'))
  try {
    const binaryPath = path.join(dir, 'claude')
    await writeFile(binaryPath, 'irrelevant')
    await chmod(binaryPath, 0o644)
    await assert.rejects(
      verifyClaudeBinary(binaryPath, 'x'.repeat(64)),
      (error: unknown) =>
        error instanceof ClaudeDriverError && error.code === 'binary_not_executable'
    )
  } finally {
    await rm(dir, { recursive: true, force: true })
  }
})
