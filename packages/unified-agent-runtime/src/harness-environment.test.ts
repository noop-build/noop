import assert from 'node:assert/strict'
import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'
import { afterEach, beforeEach, it } from 'node:test'
import {
  cliStorageEnvironment,
  openCodeEnvironment,
  hermesRoutesToCopilot,
  hermesSpawnEnvironment,
  isHermesCopilotModelRef,
} from './harness-environment.js'

const SECRET = 'sk-test-not-a-real-key-123'
let scratch: string
let userHome: string
let previousHermesHome: string | undefined

beforeEach(async () => {
  scratch = await mkdtemp(path.join(os.tmpdir(), 'hermes-env-'))
  userHome = path.join(scratch, 'user-hermes')
  previousHermesHome = process.env.HERMES_HOME
  process.env.HERMES_HOME = userHome
})

afterEach(async () => {
  await rm(scratch, { recursive: true, force: true })
  if (previousHermesHome === undefined) delete process.env.HERMES_HOME
  else process.env.HERMES_HOME = previousHermesHome
})

/** A user Hermes home on a custom OpenAI-compatible gateway, key in its own `.env`. */
async function writeCustomProviderHome() {
  await mkdir(userHome, { recursive: true })
  await writeFile(
    path.join(userHome, 'config.yaml'),
    [
      'model:',
      '  provider: custom',
      '  base_url: http://127.0.0.1:55250/v1',
      '  default: gpt-6-luna',
      '  key_env: SUB2API_API_KEY',
      '',
    ].join('\n')
  )
  await writeFile(path.join(userHome, '.env'), `SUB2API_API_KEY=${SECRET}\n`)
}

it('isolates Hermes sessions and keeps the original provider when Hermes has its own provider', async () => {
  await writeCustomProviderHome()
  const config = { home: path.join(scratch, 'noop'), copilotToken: 'gho_test', model: 'custom:gpt-6-luna' }
  assert.equal(await hermesRoutesToCopilot(config), false)
  const env = await hermesSpawnEnvironment(config, '/ws')
  assert.deepEqual(env, { HERMES_HOME: path.join(config.home, 'local'), TERMINAL_CWD: '/ws', PYTHONUNBUFFERED: '1' })
  // Hermes loads `$HERMES_HOME/.env` itself; Noop never copies the key into the spawn env.
  assert.ok(!JSON.stringify(env).includes(SECRET))
})

it('falls back to the managed Copilot home when the user Hermes has no setup', async () => {
  const home = path.join(scratch, 'noop')
  const env = await hermesSpawnEnvironment({ home, copilotToken: 'gho_test', model: 'gpt-6-luna' }, '/ws')
  assert.equal(env.HERMES_HOME, path.join(home, 'hermes-home'))
  assert.equal(env.HERMES_INFERENCE_PROVIDER, 'copilot')
  assert.equal(env.HERMES_INFERENCE_MODEL, 'gpt-6-luna')
  assert.equal(env.COPILOT_GITHUB_TOKEN, 'gho_test')
  assert.match(await readFile(path.join(home, 'hermes-home', 'config.yaml'), 'utf8'), /provider: copilot/)
})

it('routes an explicit copilot model to Copilot even when the user Hermes has its own provider', async () => {
  await writeCustomProviderHome()
  const home = path.join(scratch, 'noop')
  const env = await hermesSpawnEnvironment({ home, copilotToken: 'gho_test', model: 'copilot:claude-sonnet-5.5' }, '/ws')
  assert.equal(env.HERMES_HOME, path.join(home, 'hermes-home'))
  assert.equal(env.HERMES_INFERENCE_PROVIDER, 'copilot')
  assert.equal(env.HERMES_INFERENCE_MODEL, 'claude-sonnet-5.5')
})

it('isolates the user Hermes setup without a Copilot login, and an empty managed home without any setup', async () => {
  const home = path.join(scratch, 'noop')
  assert.equal((await hermesSpawnEnvironment({ home }, '/ws')).HERMES_HOME, path.join(home, 'hermes-home'))
  await writeCustomProviderHome()
  const env = await hermesSpawnEnvironment({ home, model: 'copilot:gpt-6-luna' }, '/ws')
  assert.equal(env.HERMES_HOME, path.join(home, 'local'))
  assert.equal(await readFile(path.join(env.HERMES_HOME, '.env'), 'utf8'), `SUB2API_API_KEY=${SECRET}\n`)
  assert.equal(env.HERMES_INFERENCE_PROVIDER, undefined)
})

it('recognises Copilot model refs', () => {
  for (const ref of ['copilot:gpt-6-luna', 'copilot/gpt-6-luna', 'github-copilot/gpt-6-luna', 'hermes/copilot:x', 'hermes/copilot/copilot:x']) {
    assert.equal(isHermesCopilotModelRef(ref), true, ref)
  }
  for (const ref of ['custom:gpt-6-luna', 'gpt-6-luna', 'openrouter:copilot-x', 'hermes/openrouter/openrouter:copilot-x']) {
    assert.equal(isHermesCopilotModelRef(ref), false, ref)
  }
})

it('separates Copilot accounts and keeps Cursor chats and project transcripts under Noop', () => {
  const state = path.join(scratch, 'state')
  const cursor = cliStorageEnvironment(state, 'cursor')
  assert.equal(cursor.CURSOR_CONFIG_DIR, path.join(state, 'harnesses', 'cursor', 'local'))
  assert.equal(cursor.CURSOR_DATA_DIR, cursor.CURSOR_CONFIG_DIR)
  const local = cliStorageEnvironment(state, 'copilot')
  const managed = cliStorageEnvironment(state, 'copilot', 'copilot:work')
  assert.notEqual(managed.COPILOT_HOME, local.COPILOT_HOME)
  assert.equal(local.COPILOT_HOME, path.join(state, 'harnesses', 'copilot', 'local'))
})

it('an ambient OpenCode database cannot override the isolated data home', () => {
  const env = openCodeEnvironment({ OPENCODE_DB: '/user/opencode.db' }, { dataHome: scratch })
  assert.equal(env.OPENCODE_DB, undefined)
  assert.equal(env.XDG_DATA_HOME, scratch)
})
