import assert from 'node:assert/strict'
import { mkdtemp, readFile, rm } from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'
import test from 'node:test'
import { AgentApiKeyStore, withAgentApiKeys } from './agent-api-key-store'

const fakeSafeStorage = {
  isEncryptionAvailable: () => true,
  encryptString: (value: string) => Buffer.from(Buffer.from(value).toString('base64')),
  decryptString: (value: Buffer) => Buffer.from(value.toString(), 'base64').toString(),
}

test('stored keys round-trip encrypted and win over the host env', async () => {
  const dir = await mkdtemp(path.join(os.tmpdir(), 'agent-api-keys-'))
  try {
    await new AgentApiKeyStore(dir, fakeSafeStorage).set('CURSOR_API_KEY', ' key-1 ')
    const store = new AgentApiKeyStore(dir, fakeSafeStorage)
    assert.deepEqual(await store.entries(), { CURSOR_API_KEY: 'key-1' })
    assert.ok(!(await readFile(store.filePath, 'utf8')).includes('key-1'))
    assert.deepEqual(
      withAgentApiKeys({ PATH: '/bin', CURSOR_API_KEY: 'host' }, await store.entries()),
      { PATH: '/bin', CURSOR_API_KEY: 'key-1' }
    )
  } finally {
    await rm(dir, { recursive: true, force: true })
  }
})
