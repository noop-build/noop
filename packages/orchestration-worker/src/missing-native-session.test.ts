import assert from 'node:assert/strict'
import { mkdtemp, rm } from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'
import test from 'node:test'
import {
  DRIVER_CONTRACT_VERSION,
  EXECUTION_PROFILE_VERSION,
  createRuntimeGeneration,
  cwdFromWorkspaceRef,
  cwdWorkspaceRef,
  type AgentDriver,
  type ExecutionProfile,
} from '@noop-build/agent-runtime-contracts'
import { canonicalRuntimeJsonDigest } from '@noop-build/runtime-protocol'
import { createOrchestrationWorker } from './index.js'
import { openSQLiteRuntimeStore } from './runtime-store.js'

const MISSING_THREAD = '01a0e018-400c-73f0-a2aa-8214b8e17ec0'

test('a missing Codex rollout is retired on first use without blocking startup', async () => {
  const directory = await mkdtemp(path.join(os.tmpdir(), 'noop-worker-'))
  const runtime = createRuntimeGeneration('runtime-test', 1)
  const profile: ExecutionProfile = {
    profileVersion: EXECUTION_PROFILE_VERSION,
    driver: {
      driverId: 'codex',
      requiredContractVersion: DRIVER_CONTRACT_VERSION,
    },
    workspaceRef: 'workspace:local-test',
    approvalPolicy: { policyRef: 'on-request' },
    toolGrants: [],
    mcpServerRefs: [],
    credentialRefs: [],
  }
  const digest = canonicalRuntimeJsonDigest(profile)
  const opened = await openSQLiteRuntimeStore({
    databasePath: path.join(directory, 'worker.sqlite'),
    runtimeId: runtime.runtimeId,
    generation: runtime.generation,
    bootId: 'boot-test',
  })
  const resumed: string[] = []
  const driver = fakeDriver(resumed)
  try {
    await opened.store.recordSessionBinding(
      {
        sessionId: 'thread-missing',
        nativeSessionId: MISSING_THREAD,
        generationFence: runtime.fence,
      },
      bindingMetadata(profile, digest)
    )
    await opened.store.recordSessionBinding(
      {
        sessionId: 'thread-healthy',
        nativeSessionId: 'thread-still-present',
        generationFence: runtime.fence,
      },
      bindingMetadata(profile, digest)
    )
    const worker = createOrchestrationWorker({
      driver,
      runtimeId: runtime.runtimeId,
      runtimeGeneration: runtime.generation,
      workspaceResolver: async () => '/tmp/workspace',
      runtimeStore: opened.store,
      driverId: 'codex',
      driverContractVersion: DRIVER_CONTRACT_VERSION,
    })
    const acceptance = await worker.dispatch({
      commandId: 'initialize-1',
      runtimeId: runtime.runtimeId,
      generation: runtime.generation,
      command: {
        kind: 'runtime.initialize',
        clientInfo: { name: 'test', title: 'Test', version: '0' },
        capabilities: {
          methods: [],
          eventSchemaVersions: [],
          inputPartKinds: [],
          notificationMethods: null,
          experimentalCapabilities: [],
        },
      },
    })
    assert.equal(acceptance.accepted, true)
    // Startup loads no native session; each one is resumed on first use.
    assert.deepEqual(resumed, [])
    const missing = await worker.dispatch({
      commandId: 'resume-missing',
      runtimeId: runtime.runtimeId,
      generation: runtime.generation,
      command: { kind: 'session.resume', sessionId: 'thread-missing' },
    })
    assert.equal(missing.accepted, false)
    const healthy = await worker.dispatch({
      commandId: 'resume-healthy',
      runtimeId: runtime.runtimeId,
      generation: runtime.generation,
      command: { kind: 'session.resume', sessionId: 'thread-healthy' },
    })
    assert.equal(healthy.accepted, true)
    assert.deepEqual([...new Set(resumed)], ['thread-healthy'])
    const snapshot = await opened.store.snapshot()
    assert.deepEqual(
      snapshot.sessionBindings.map((binding) => binding.sessionId),
      ['thread-healthy']
    )
  } finally {
    await opened.close()
    await rm(directory, { recursive: true, force: true })
  }
})

test('session.resume with a driver moves the session to that account and keeps it there', async () => {
  const directory = await mkdtemp(path.join(os.tmpdir(), 'noop-worker-'))
  const runtime = createRuntimeGeneration('runtime-test', 1)
  const driverOf = (accountRef: string) => ({
    driverId: 'codex',
    requiredContractVersion: DRIVER_CONTRACT_VERSION,
    configRef: `codex-account:${accountRef}`,
  })
  const profile: ExecutionProfile = {
    profileVersion: EXECUTION_PROFILE_VERSION,
    driver: driverOf('acct-a'),
    workspaceRef: 'workspace:local-test',
    approvalPolicy: { policyRef: 'on-request' },
    toolGrants: [],
    mcpServerRefs: [],
    credentialRefs: [],
    instructions: 'bot digest',
  }
  const opened = await openSQLiteRuntimeStore({
    databasePath: path.join(directory, 'worker.sqlite'),
    runtimeId: runtime.runtimeId,
    generation: runtime.generation,
    bootId: 'boot-test',
  })
  const seen: Parameters<AgentDriver['resumeSession']>[0][] = []
  const driver: AgentDriver = {
    ...fakeDriver([]),
    async resumeSession(input) {
      seen.push(input)
      return {
        sessionId: input.sessionId,
        nativeSessionId: input.nativeSessionId,
        generationFence: input.generationFence,
      }
    },
  }
  try {
    await opened.store.recordSessionBinding(
      { sessionId: 'thread-1', nativeSessionId: 'native-1', generationFence: runtime.fence },
      bindingMetadata(profile, canonicalRuntimeJsonDigest(profile))
    )
    const worker = createOrchestrationWorker({
      driver,
      runtimeId: runtime.runtimeId,
      runtimeGeneration: runtime.generation,
      workspaceResolver: async () => '/tmp/workspace',
      runtimeStore: opened.store,
      driverId: 'codex',
      driverContractVersion: DRIVER_CONTRACT_VERSION,
    })
    await worker.dispatch({
      commandId: 'initialize-1',
      runtimeId: runtime.runtimeId,
      generation: runtime.generation,
      command: {
        kind: 'runtime.initialize',
        clientInfo: { name: 'test', title: 'Test', version: '0' },
        capabilities: {
          methods: [],
          eventSchemaVersions: [],
          inputPartKinds: [],
          notificationMethods: null,
          experimentalCapabilities: [],
        },
      },
    })
    const dispatchResume = (commandId: string, accountRef?: string) =>
      worker.dispatch({
        commandId,
        runtimeId: runtime.runtimeId,
        generation: runtime.generation,
        command: {
          kind: 'session.resume',
          sessionId: 'thread-1',
          ...(accountRef ? { driver: driverOf(accountRef) } : {}),
        },
      })
    // The worker may first restore the session on its stored account; the move is the last resume.
    assert.equal((await dispatchResume('move', 'acct-b')).accepted, true)
    const moved = seen.at(-1)!
    assert.equal(moved.nativeSessionId, 'native-1')
    assert.deepEqual(moved.executionProfile, { ...profile, driver: driverOf('acct-b') })
    assert.deepEqual(moved.fromExecutionProfile, profile)
    const [binding] = (await opened.store.snapshot()).sessionBindings
    assert.equal(binding!.executionProfile.driver.configRef, 'codex-account:acct-b')
    // A later plain resume stays on the new account.
    assert.equal((await dispatchResume('plain')).accepted, true)
    assert.equal(seen.at(-1)!.executionProfile!.driver.configRef, 'codex-account:acct-b')
    assert.equal(seen.at(-1)!.fromExecutionProfile, undefined)
  } finally {
    await opened.close()
    await rm(directory, { recursive: true, force: true })
  }
})

test('session.resume with a workspaceRef moves the session to that directory, durably', async () => {
  const directory = await mkdtemp(path.join(os.tmpdir(), 'noop-worker-'))
  const databasePath = path.join(directory, 'worker.sqlite')
  const profile: ExecutionProfile = {
    profileVersion: EXECUTION_PROFILE_VERSION,
    driver: { driverId: 'codex', requiredContractVersion: DRIVER_CONTRACT_VERSION },
    workspaceRef: 'workspace:local-test',
    approvalPolicy: { policyRef: 'on-request' },
    toolGrants: [],
    mcpServerRefs: [],
    credentialRefs: [],
  }
  const botFolder = '/noop/bots/bot-1/workspace'
  const seen: Parameters<AgentDriver['resumeSession']>[0][] = []
  const driver: AgentDriver = {
    ...fakeDriver([]),
    async resumeSession(input) {
      seen.push(input)
      return { sessionId: input.sessionId, nativeSessionId: input.nativeSessionId, generationFence: input.generationFence }
    },
  }
  // A restart reopens the store on the same (persistent) runtime generation.
  const generation = 1
  const start = async (boot: string) => {
    const runtime = createRuntimeGeneration('runtime-test', generation)
    const opened = await openSQLiteRuntimeStore({ databasePath, runtimeId: runtime.runtimeId, generation, bootId: boot })
    const worker = createOrchestrationWorker({
      driver,
      runtimeId: runtime.runtimeId,
      runtimeGeneration: generation,
      workspaceResolver: async (ref) => cwdFromWorkspaceRef(ref) ?? '/repo',
      runtimeStore: opened.store,
      driverId: 'codex',
      driverContractVersion: DRIVER_CONTRACT_VERSION,
    })
    await worker.dispatch({
      commandId: `initialize-${boot}`,
      runtimeId: runtime.runtimeId,
      generation,
      command: {
        kind: 'runtime.initialize',
        clientInfo: { name: 'test', title: 'Test', version: '0' },
        capabilities: { methods: [], eventSchemaVersions: [], inputPartKinds: [], notificationMethods: null, experimentalCapabilities: [] },
      },
    })
    const resume = (commandId: string, workspaceRef?: string) =>
      worker.dispatch({
        commandId,
        runtimeId: runtime.runtimeId,
        generation,
        command: { kind: 'session.resume', sessionId: 'thread-1', ...(workspaceRef ? { workspaceRef } : {}) },
      })
    return { opened, resume, fence: runtime.fence }
  }
  try {
    const first = await start('boot-1')
    await first.opened.store.recordSessionBinding(
      { sessionId: 'thread-1', nativeSessionId: 'native-1', generationFence: first.fence },
      bindingMetadata(profile, canonicalRuntimeJsonDigest(profile))
    )
    const moved = await first.resume('move', cwdWorkspaceRef(botFolder)); assert.equal(moved.accepted, true, JSON.stringify(moved))
    // Resumed once, in the new folder only.
    assert.equal(seen.length, 1)
    assert.equal(seen[0]!.workspaceRoot, botFolder)
    assert.deepEqual(seen[0]!.executionProfile, { ...profile, workspaceRef: cwdWorkspaceRef(botFolder) })
    // A session open in its Driver does not move.
    assert.equal((await first.resume('move-again', cwdWorkspaceRef('/elsewhere'))).accepted, false)
    await first.opened.close()

    // After a restart the session resumes in the bot folder.
    const second = await start('boot-2')
    try {
      const plain = await second.resume('plain')
      assert.equal(plain.accepted, true, JSON.stringify(plain))
      assert.equal(seen.at(-1)!.workspaceRoot, botFolder)
      const [binding] = (await second.opened.store.snapshot()).sessionBindings
      assert.equal(binding!.executionProfile.workspaceRef, cwdWorkspaceRef(botFolder))
    } finally {
      await second.opened.close()
    }
  } finally {
    await rm(directory, { recursive: true, force: true })
  }
})

function bindingMetadata(profile: ExecutionProfile, digest: string) {
  return {
    driverId: profile.driver.driverId,
    driverContractVersion: profile.driver.requiredContractVersion,
    executionProfile: profile,
    executionProfileVersion: profile.profileVersion,
    executionProfileDigest: digest,
    processGeneration: 1,
  }
}

function fakeDriver(resumed: string[]): AgentDriver {
  return {
    descriptor: () => ({
      driverId: 'codex',
      contractVersion: DRIVER_CONTRACT_VERSION,
      nativeSchemaVersion: 'test',
      supportedExecutionProfileVersions: [EXECUTION_PROFILE_VERSION],
      capabilities: ['sessions'],
      supportedInputParts: ['text'],
      supportedEventTypes: ['thread.started'],
      requiredArtifacts: [],
    }),
    async initialize() {
      return {
        capabilities: {
          sessions: true,
          turns: true,
          interrupts: false,
          steer: false,
          serverRequests: false,
        },
        driverGeneration: 1,
      }
    },
    async startSession(input) {
      return {
        sessionId: input.sessionId,
        nativeSessionId: input.sessionId,
        generationFence: input.generationFence,
      }
    },
    async resumeSession(input) {
      if (input.nativeSessionId === MISSING_THREAD) {
        throw new Error(
          `driver_protocol_error: ${JSON.stringify({
            code: -32600,
            message: `no rollout found for thread id ${MISSING_THREAD}`,
          })}`
        )
      }
      resumed.push(input.sessionId)
      return {
        sessionId: input.sessionId,
        nativeSessionId: input.nativeSessionId,
        generationFence: input.generationFence,
      }
    },
    async dispatch(input) {
      return { accepted: true, commandId: input.commandId }
    },
    async *events() {},
    async respond() {},
    async interrupt() {},
    async shutdown() {},
  }
}

test('the effort a driver reports when a stored session is resumed reaches the outbox once', async () => {
  const directory = await mkdtemp(path.join(os.tmpdir(), 'noop-worker-'))
  const runtime = createRuntimeGeneration('runtime-test', 1)
  const profile: ExecutionProfile = {
    profileVersion: EXECUTION_PROFILE_VERSION,
    driver: { driverId: 'codex', requiredContractVersion: DRIVER_CONTRACT_VERSION },
    workspaceRef: 'workspace:local-test',
    approvalPolicy: { policyRef: 'on-request' },
    toolGrants: [],
    mcpServerRefs: [],
    credentialRefs: [],
  }
  const opened = await openSQLiteRuntimeStore({
    databasePath: path.join(directory, 'worker.sqlite'),
    runtimeId: runtime.runtimeId,
    generation: runtime.generation,
    bootId: 'boot-test',
  })
  const bound = new Set<string>()
  const driver: AgentDriver = {
    ...fakeDriver([]),
    // Like Codex: the effort comes with the thread/resume response; an
    // already-bound session returns its binding without one.
    async resumeSession(input) {
      const first = !bound.has(input.sessionId)
      bound.add(input.sessionId)
      return {
        sessionId: input.sessionId,
        nativeSessionId: input.nativeSessionId,
        generationFence: input.generationFence,
        ...(first ? { reasoningEffort: 'high' as const } : {}),
      }
    },
  }
  try {
    await opened.store.recordSessionBinding(
      { sessionId: 'thread-1', nativeSessionId: 'native-1', generationFence: runtime.fence },
      bindingMetadata(profile, canonicalRuntimeJsonDigest(profile))
    )
    const worker = createOrchestrationWorker({
      driver,
      runtimeId: runtime.runtimeId,
      runtimeGeneration: runtime.generation,
      workspaceResolver: async () => '/tmp/workspace',
      runtimeStore: opened.store,
      driverId: 'codex',
      driverContractVersion: DRIVER_CONTRACT_VERSION,
    })
    await worker.dispatch({
      commandId: 'initialize-1',
      runtimeId: runtime.runtimeId,
      generation: runtime.generation,
      command: {
        kind: 'runtime.initialize',
        clientInfo: { name: 'test', title: 'Test', version: '0' },
        capabilities: {
          methods: [],
          eventSchemaVersions: [],
          inputPartKinds: [],
          notificationMethods: null,
          experimentalCapabilities: [],
        },
      },
    })
    const resume = await worker.dispatch({
      commandId: 'resume-1',
      runtimeId: runtime.runtimeId,
      generation: runtime.generation,
      command: { kind: 'session.resume', sessionId: 'thread-1' },
    })
    assert.equal(resume.accepted, true)
    const efforts = (await opened.store.snapshot()).outbox.filter(
      (event) => event.sessionId === 'thread-1' && event.agentEvent.event.type === 'thread.metadataChanged'
    )
    assert.deepEqual(
      efforts.map((event) => event.agentEvent.event),
      [{ type: 'thread.metadataChanged', reasoningEffort: 'high' }]
    )
  } finally {
    await opened.close()
    await rm(directory, { recursive: true, force: true })
  }
})
