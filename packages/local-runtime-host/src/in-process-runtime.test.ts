import assert from 'node:assert/strict'
import { createHash } from 'node:crypto'
import { chmod, mkdtemp, rm, writeFile } from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'
import test from 'node:test'
import { startLocalRuntimeHost } from './index.js'

test('startLocalRuntimeHost runs AppServer and OrchestrationWorker in a single Node process', async () => {
  const tempRoot = await mkdtemp(path.join(os.tmpdir(), 'noop-single-proc-'))
  try {
    const fakePiScript = path.join(tempRoot, 'fake-pi.mjs')
    const scriptBody = '#!/usr/bin/env node\nprocess.exit(0)\n'
    await writeFile(fakePiScript, scriptBody, 'utf8')
    await chmod(fakePiScript, 0o755)
    const sha256 = createHash('sha256').update(scriptBody).digest('hex')
    const workspaceDir = path.join(tempRoot, 'workspace')
    const stateDir = path.join(tempRoot, 'state')

    const host = await startLocalRuntimeHost({
      driver: {
        driverId: 'pi',
        binary: fakePiScript,
        binarySha256: sha256,
        home: path.join(tempRoot, 'pi-home'),
      },
      stateDirectory: stateDir,
      runtimeGeneration: 1,
      queueCapacity: 32,
      heartbeatIntervalMs: 250,
      shutdownTimeoutMs: 5_000,
      projects: [{ projectId: 'local-test', workspaceRoot: workspaceDir }],
    })

    try {
      const client = host.createInProcessClient('single-process-test-conn')
      const initPayload = (await client.request({
        jsonrpc: '2.0',
        id: 1,
        method: 'initialize',
        params: {
          protocolVersion: '1',
          clientInfo: { name: 'test', title: 'Test', version: '0.1.0' },
        },
      } as never)) as { result?: { protocolVersion?: string } }
      assert.equal(initPayload.result?.protocolVersion, '1')
    } finally {
      await host.shutdown('test-complete')
    }
  } finally {
    await rm(tempRoot, { recursive: true, force: true })
  }
})
