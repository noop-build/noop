import assert from 'node:assert/strict'
import { mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import test from 'node:test'
import { resolveNoopHome } from './noop-home.ts'
import { LOCAL_CODEX_ACCOUNT_REF } from './codex-profile-ids.ts'
import { OPENAI_API_KEY_ACCOUNT_REF } from '@noop-build/agent-runtime-contracts'
import { buildCodexRuntimeLanes } from './codex-runtime-lanes.ts'

test('only the API key lane carries the stored OpenAI key', () => {
  const lanes = buildCodexRuntimeLanes({
    noopHome: resolveNoopHome({ homePath: '/tmp' }),
    accounts: [
      {
        accountRef: 'acct-chatgpt-local',
        home: '/tmp/chatgpt',
        quotaFile: '/tmp/noop/chatgpt-quota.json',
        kind: 'chatgpt',
      },
      {
        accountRef: OPENAI_API_KEY_ACCOUNT_REF,
        home: '/tmp/byok',
        quotaFile: '/tmp/noop/byok-quota.json',
        kind: 'byok',
      },
    ],
    openaiApiKey: 'sk-proj-userkey',
  })

  assert.deepEqual(lanes[0], {
    accountRef: 'acct-chatgpt-local',
    home: '/tmp/chatgpt',
    quotaFile: '/tmp/noop/chatgpt-quota.json',
    kind: 'chatgpt',
    configOverrides: [
      'plugins.codex-app-tools@openai-bundled.enabled=false',
      'sqlite_home="/tmp/chatgpt"',
    ],
  })
  assert.deepEqual(lanes[1], {
    accountRef: OPENAI_API_KEY_ACCOUNT_REF,
    home: '/tmp/byok',
    quotaFile: '/tmp/noop/byok-quota.json',
    kind: 'byok',
    env: { OPENAI_API_KEY: 'sk-proj-userkey' },
  })
})

test('local Codex shares setup but keeps resumable sessions in the Noop profile', (t) => {
  const root = mkdtempSync(path.join(os.tmpdir(), 'noop-codex-'))
  t.after(() => rmSync(root, { recursive: true, force: true }))
  const noopHome = resolveNoopHome({ homePath: root })
  const source = path.join(root, '.codex')
  mkdirSync(path.join(source, 'sessions'), { recursive: true })
  writeFileSync(path.join(source, 'auth.json'), '{}')
  writeFileSync(path.join(source, 'config.toml'), 'model = "test"')
  const accountRef = LOCAL_CODEX_ACCOUNT_REF
  const lane = () => buildCodexRuntimeLanes({
    noopHome,
    accounts: [{ accountRef, home: source, quotaFile: noopHome.accounts.codex.quota(accountRef), kind: 'chatgpt' }],
  })[0]
  const { home, configOverrides } = lane()
  assert.equal(home, noopHome.runtime.localDesktop.codexHome(accountRef))
  assert.ok(configOverrides?.includes(`sqlite_home=${JSON.stringify(home)}`))
  assert.equal(readFileSync(path.join(home, 'config.toml'), 'utf8'), 'model = "test"')
  mkdirSync(path.join(home, 'sessions'))
  mkdirSync(path.join(home, 'skills'))
  writeFileSync(path.join(home, 'sessions', 'rollout.jsonl'), '{}')
  writeFileSync(path.join(source, 'auth.json'), '{"updated":true}')
  assert.equal(readFileSync(path.join(lane().home, 'auth.json'), 'utf8'), '{"updated":true}')
  assert.deepEqual(readdirSync(path.join(source, 'sessions')), [])
})
