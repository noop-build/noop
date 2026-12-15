import assert from 'node:assert/strict'
import { mkdtemp, rm } from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'
import test from 'node:test'
import { createAppServer } from '@noop-build/app-server'
import { validateRuntimeProtocolMethodParams } from '@noop-build/runtime-protocol'
import {
  cwdFromWorkspaceRef,
  EXECUTION_PROFILE_VERSION,
  type AgentRuntime,
  type RuntimeCommand,
} from '@noop-build/agent-runtime-contracts'

// thread/resume `cwd` moves a thread (a bot chat from before bots) into another
// folder: the session resumes with that directory's workspaceRef and the
// thread belongs to the given project from then on, across restarts.
test('thread/resume with a cwd moves the session there and the thread to its project', async () => {
  const stateDirectory = await mkdtemp(path.join(os.tmpdir(), 'noop-resume-cwd-'))
  const botFolder = await mkdtemp(path.join(os.tmpdir(), 'noop-bot-folder-'))
  try {
    const resumes: Extract<RuntimeCommand, { kind: 'session.resume' }>[] = []
    const runtime: AgentRuntime = {
      async dispatch(intent) {
        if (intent.command.kind === 'session.resume') resumes.push(intent.command)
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
    const projects = [
      {
        projectId: 'repo',
        workspaceRoot: '/repo',
        executionProfile: {
          profileVersion: EXECUTION_PROFILE_VERSION,
          driver: { driverId: 'claude', requiredContractVersion: '1' },
          workspaceRef: 'workspace:repo',
          approvalPolicy: { policyRef: 'never' },
          toolGrants: [],
          mcpServerRefs: [],
          credentialRefs: [],
        },
      },
    ]
    const connect = async (appServer: ReturnType<typeof createAppServer>) => {
      const client = appServer.createInProcessClient('c1')
      let id = 0
      const call = (method: string, params: unknown) =>
        client.request({ jsonrpc: '2.0', id: ++id, method, params } as never) as Promise<{
          result?: Record<string, unknown>
          error?: { message: string }
        }>
      await call('initialize', { protocolVersion: '1', clientInfo: { name: 'test', version: '0' } })
      await client.notify({ jsonrpc: '2.0', method: 'initialized' } as never)
      return call
    }
    const projectOf = async (call: Awaited<ReturnType<typeof connect>>, threadId: string) =>
      ((await call('thread/read', { threadId })).result!.thread as { projectId: string }).projectId

    const first = createAppServer({ runtime, queueCapacity: 16, projects, stateDirectory })
    const call = await connect(first)
    const threadId = (await call('thread/start', { projectId: 'repo', idempotencyKey: 'start' })).result!.threadId as string
    assert.equal(await projectOf(call, threadId), 'repo')

    const moved = await call('thread/resume', { threadId, projectId: 'bot-project', cwd: botFolder, idempotencyKey: 'move' })
    assert.equal(moved.error, undefined, moved.error?.message)
    assert.equal(resumes.length, 1)
    assert.equal(cwdFromWorkspaceRef(resumes[0]!.workspaceRef!), botFolder)
    // The worker validates session.resume commands against the runtime protocol schema.
    assert.deepEqual(
      validateRuntimeProtocolMethodParams('command/dispatch', {
        runtimeId: 'r1',
        generation: 1,
        commandId: 'c1',
        commandSequence: 1,
        requiredCapability: 'session.resume',
        command: resumes[0],
      }),
      { ok: true }
    )
    assert.equal(await projectOf(call, threadId), 'bot-project')

    // A relative cwd moves nothing.
    const relative = await call('thread/resume', { threadId, cwd: 'relative', idempotencyKey: 'relative' })
    assert.equal(relative.error?.message, 'cwd must be an absolute path.')
    assert.equal(resumes.length, 1)
    await first.shutdown('test')

    // The thread's new project survives a restart.
    const second = createAppServer({ runtime, queueCapacity: 16, projects, stateDirectory })
    assert.equal(await projectOf(await connect(second), threadId), 'bot-project')
    await second.shutdown('test')
  } finally {
    await rm(stateDirectory, { recursive: true, force: true })
    await rm(botFolder, { recursive: true, force: true })
  }
})
