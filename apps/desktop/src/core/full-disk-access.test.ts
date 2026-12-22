import assert from 'node:assert/strict'
import { chmod, mkdtemp, rm, writeFile } from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'
import { test } from 'node:test'
import { hasFullDiskAccess, isFileAccessPromptLine } from './full-disk-access'

test('hasFullDiskAccess: unreadable means no access, missing means unknown (true)', { skip: process.platform !== 'darwin' }, async () => {
  const dir = await mkdtemp(path.join(os.tmpdir(), 'noop-fda-'))
  try {
    const locked = path.join(dir, 'TCC.db')
    await writeFile(locked, '')
    await chmod(locked, 0o000)
    assert.equal(await hasFullDiskAccess(locked), false)
    assert.equal(await hasFullDiskAccess(path.join(dir, 'missing.db')), true)
    await chmod(locked, 0o600)
    assert.equal(await hasFullDiskAccess(locked), true)
  } finally {
    await rm(dir, { recursive: true, force: true })
  }
})

test('isFileAccessPromptLine matches the tccd prompt response for this bundle id only', () => {
  const line =
    'CFUserNotification response: 0x0; service kTCCServiceSystemPolicyDocumentsFolder and subject build.noop.desktop'
  assert.equal(isFileAccessPromptLine(line, 'build.noop.desktop'), true)
  assert.equal(isFileAccessPromptLine(line, 'com.github.Electron'), false)
})
