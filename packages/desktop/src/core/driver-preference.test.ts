import assert from 'node:assert/strict'
import { mkdtemp, rm, writeFile } from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'
import { test } from 'node:test'
import { DesktopDriverPreferenceController, installedDesktopDrivers, type DesktopDriverId } from './driver-preference'

async function resolve(installed: DesktopDriverId[], stored?: DesktopDriverId) {
  const dir = await mkdtemp(path.join(os.tmpdir(), 'noop-driver-pref-'))
  try {
    if (stored) {
      await writeFile(path.join(dir, 'desktop-driver-preference.json'), JSON.stringify({ version: 1, driverId: stored, locked: false }))
    }
    return (await new DesktopDriverPreferenceController({ userDataDirectory: dir }).initialize(new Set(installed))).driverId
  } finally {
    await rm(dir, { recursive: true, force: true })
  }
}

test('the primary driver is the preferred one when installed, otherwise the first installed one', async () => {
  assert.equal(await resolve(['codex', 'claude', 'opencode'], 'opencode'), 'opencode')
  // No Codex (the default preference): a Claude Code or OpenCode user still gets a driver.
  assert.equal(await resolve(['claude', 'opencode']), 'claude')
  assert.equal(await resolve(['opencode']), 'opencode')
  assert.equal(await resolve(['opencode'], 'claude'), 'opencode')
  // None installed: the preference stands and nothing is installed to run it.
  assert.equal(await resolve([]), 'codex')
})

test('a driver counts as installed when discovered or named through its binary variable', () => {
  const agent = (id: string) => ({ id, executablePath: `/bin/${id}` }) as Parameters<typeof installedDesktopDrivers>[0][number]
  assert.deepEqual([...installedDesktopDrivers([agent('claude'), agent('cursor')], {})], ['claude'])
  assert.deepEqual([...installedDesktopDrivers([], { NOOP_DESKTOP_OPENCODE_BINARY: '/opt/opencode' })], ['opencode'])
})
