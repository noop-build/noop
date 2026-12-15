import assert from 'node:assert/strict'
import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'
import test from 'node:test'
import { createAppServer } from '@noop-build/app-server'
import { validateRuntimeProtocolMethodParams } from '@noop-build/runtime-protocol'
import {
  cwdFromWorkspaceRef,
  EXECUTION_PROFILE_VERSION,
  type AgentRuntime,
  type ExecutionProfile,
} from '@noop-build/agent-runtime-contracts'

// thread/start `cwd` runs a thread in any folder with no catalog entry: the
// session.start profile carries the directory in its workspaceRef.
test('thread/start with an absolute cwd starts a session whose workspaceRef resolves to it', async () => {
  const started: ExecutionProfile[] = []
  const runtime: AgentRuntime = {
    async dispatch(intent) {
      if (intent.command.kind === 'session.start') started.push(intent.command.executionProfile)
      return {
        accepted: true,
        commandId: intent.commandId,
        ...(intent.command.kind === 'runtime.initialize'
          ? {
              initialization: {
                executionAuthority: 'test',
                runtimeGeneration: { runtimeId: 'test', generation: 1 },
              } as never,
            }
          : {}),
      }
    },
    async *events() {},
    async snapshot() {
      return {} as never
    },
    async shutdown() {},
  }
  const appServer = createAppServer({
    runtime,
    queueCapacity: 16,
    projects: [
      {
        projectId: 'p1',
        workspaceRoot: '/repo',
        executionProfile: {
          profileVersion: EXECUTION_PROFILE_VERSION,
          driver: { driverId: 'claude', requiredContractVersion: '1' },
          workspaceRef: 'workspace:p1',
          approvalPolicy: { policyRef: 'never' },
          toolGrants: [],
          mcpServerRefs: [],
          credentialRefs: [],
        },
      },
    ],
  })
  const client = appServer.createInProcessClient('c1')
  let id = 0
  const call = (method: string, params: unknown) =>
    client.request({ jsonrpc: '2.0', id: ++id, method, params } as never) as Promise<{
      result?: Record<string, unknown>
      error?: { message: string }
    }>
  await call('initialize', { protocolVersion: '1', clientInfo: { name: 'test', version: '0' } })
  await client.notify({ jsonrpc: '2.0', method: 'initialized' } as never)

  const root = await mkdtemp(path.join(os.tmpdir(), 'noop-cwd-'))
  const cwd = path.join(root, 'some project', 'ü')
  await mkdir(cwd, { recursive: true })
  const response = await call('thread/start', { cwd, idempotencyKey: 'k1' })
  assert.equal(response.error, undefined, response.error?.message)
  assert.equal(started.length, 1)
  assert.equal(cwdFromWorkspaceRef(started[0]!.workspaceRef), cwd)
  assert.equal(started[0]!.driver.driverId, 'claude')
  // The worker validates session.start profiles against the runtime protocol schema.
  assert.deepEqual(
    validateRuntimeProtocolMethodParams('command/dispatch', {
      runtimeId: 'r1',
      generation: 1,
      commandId: 'c1',
      commandSequence: 1,
      requiredCapability: 'session.start',
      command: { kind: 'session.start', sessionId: 's1', executionProfile: started[0] },
    }),
    { ok: true }
  )

  const relative = await call('thread/start', { cwd: 'relative/dir', idempotencyKey: 'k2' })
  assert.equal(relative.error?.message, 'cwd must be an absolute path.')

  // A cwd that is missing or a file never starts a session.
  const missing = await call('thread/start', { cwd: path.join(root, 'missing'), idempotencyKey: 'k3' })
  assert.match(missing.error?.message ?? '', /cwd does not exist/)
  const file = path.join(root, 'file.txt')
  await writeFile(file, 'x')
  const notDirectory = await call('thread/start', { cwd: file, idempotencyKey: 'k4' })
  assert.match(notDirectory.error?.message ?? '', /cwd is not a directory/)
  assert.equal(started.length, 1)

  // With a projectId the thread belongs to that project (e.g. a bot's folder
  // the runtime catalog does not list) while running in cwd.
  const labelled = await call('thread/start', { cwd, projectId: 'local-bot-folder', idempotencyKey: 'k5' })
  assert.equal(labelled.error, undefined, labelled.error?.message)
  const read = await call('thread/read', { threadId: labelled.result!.threadId })
  assert.equal((read.result!.thread as { projectId: string }).projectId, 'local-bot-folder')
  assert.equal(cwdFromWorkspaceRef(started[1]!.workspaceRef), cwd)
  await rm(root, { recursive: true, force: true })
})
