import assert from 'node:assert/strict'
import { mkdtemp, rm, writeFile } from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'
import test from 'node:test'
import { loadDesktopEnvironment } from './desktop-env.ts'

test('login-enabled local Desktop defaults to the local auth and BFF origins', async () => {
  const root = await mkdtemp(path.join(os.tmpdir(), 'noop-desktop-env-'))
  try {
    await writeFile(
      path.join(root, '.env.local'),
      [
        'AUTH_SERVICE_URL="http://localhost:4299"',
        'NOOP_DESKTOP_LOGIN_ENABLED="true"',
        '',
      ].join('\n')
    )
    const env: NodeJS.ProcessEnv = {}
    const loaded = loadDesktopEnvironment({
      appPath: root,
      env,
      isPackaged: false,
      resourcesPath: root,
    })
    assert.equal(loaded.loginEnabled, true)
    assert.equal(loaded.authServiceUrl, 'http://localhost:4299')
    assert.equal(loaded.productBffUrl, 'http://localhost:4302')
    assert.equal(env.BFF_URL, 'http://localhost:4302')
  } finally {
    await rm(root, { recursive: true, force: true })
  }
})

test('OSS local-only Desktop can omit BFF_URL', async () => {
  const root = await mkdtemp(path.join(os.tmpdir(), 'noop-desktop-env-oss-'))
  try {
    await writeFile(
      path.join(root, '.env.local'),
      [
        'AUTH_SERVICE_URL="http://localhost:4299"',
        'NOOP_DESKTOP_LOGIN_ENABLED="false"',
        '',
      ].join('\n')
    )
    const loaded = loadDesktopEnvironment({
      appPath: root,
      env: {},
      isPackaged: false,
      resourcesPath: root,
    })
    assert.equal(loaded.loginEnabled, false)
    assert.equal(loaded.productBffUrl, null)
  } finally {
    await rm(root, { recursive: true, force: true })
  }
})

test('packaged login builds require an HTTPS product BFF origin', async () => {
  const root = await mkdtemp(path.join(os.tmpdir(), 'noop-desktop-env-pkg-'))
  try {
    await writeFile(
      path.join(root, '.env.production'),
      [
        'AUTH_SERVICE_URL="https://auth.noop.build"',
        'BFF_URL="https://api.noop.build"',
        'NOOP_DESKTOP_LOGIN_ENABLED="true"',
        '',
      ].join('\n')
    )
    const loaded = loadDesktopEnvironment({
      appPath: root,
      env: {},
      isPackaged: true,
      resourcesPath: root,
    })
    assert.equal(loaded.productBffUrl, 'https://api.noop.build')
  } finally {
    await rm(root, { recursive: true, force: true })
  }
})
