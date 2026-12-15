import assert from 'node:assert/strict'
import { mkdtemp, readFile } from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'
import { it } from 'node:test'
import { fileURLToPath } from 'node:url'
import {
  DRIVER_CONTRACT_VERSION,
  EXECUTION_PROFILE_VERSION,
  type AgentEvent,
} from '@noop-build/agent-runtime-contracts'
import { AcpAgentDriver } from './acp-agent-driver.js'
import { createHermesAcpProfile, normalizeHermesModelId } from './hermes-acp-profile.js'
import { hermesRoutesToCopilot, isHermesCopilotModelRef, stripHermesProviderPrefix } from '../../harness-environment.js'

const fixtures = path.join(
  path.dirname(fileURLToPath(import.meta.url)),
  '..',
  '..',
  '__fixtures__'
)

// Hand-written fixture in the shape the old Hermes driver handled; not a recorded Hermes run.
it('switches Hermes model and mode best-effort and classifies Hermes tools', async (t) => {
  const scratch = await mkdtemp(path.join(os.tmpdir(), 'hermes-profile-'))
  // An empty user Hermes home: no own provider, so the Copilot login drives Hermes.
  const previousHermesHome = process.env.HERMES_HOME
  process.env.HERMES_HOME = path.join(scratch, 'user-hermes')
  t.after(() => {
    if (previousHermesHome === undefined) delete process.env.HERMES_HOME
    else process.env.HERMES_HOME = previousHermesHome
  })
  const clientLog = path.join(scratch, 'client.jsonl')
  const config = {
    binary: path.join(fixtures, 'acp-replay-cli.mjs'),
    home: path.join(scratch, 'home'),
    model: 'gpt-6-luna',
    copilotToken: 'test-token',
    environment: {
      ACP_REPLAY_RECORDING: path.join(fixtures, 'hermes-edit-turn.jsonl'),
      ACP_REPLAY_CLIENT_LOG: clientLog,
    },
  }
  const driver = new AcpAgentDriver(createHermesAcpProfile(config), config)
  await driver.initialize({} as never)
  await driver.startSession({
    sessionId: 's1',
    generationFence: 'g1',
    workspaceRoot: path.join(scratch, 'ws'),
    executionProfile: {
      profileVersion: EXECUTION_PROFILE_VERSION,
      driver: {
        driverId: 'hermes',
        requiredContractVersion: DRIVER_CONTRACT_VERSION,
      },
      workspaceRef: 'w1',
      approvalPolicy: { policyRef: 'ask' },
      toolGrants: [],
      mcpServerRefs: [],
      credentialRefs: [],
    },
    executionProfileDigest: 'digest',
  })
  await driver.dispatch({
    commandId: 'c1',
    command: {
      kind: 'turn.dispatch',
      sessionId: 's1',
      turnId: 't1',
      input: {
        schemaVersion: 'agent-input-v1',
        parts: [{ type: 'text', text: 'edit notes.txt' }],
      },
    },
  } as Parameters<typeof driver.dispatch>[0])

  const payloads: AgentEvent['payload'][] = []
  for await (const batch of driver.events({} as never)) {
    for (const event of batch.events) {
      payloads.push(event.payload)
      if (event.payload.type === 'approval.requested') {
        await driver.respond({
          sessionId: 's1',
          requestId: event.payload.request.requestRef,
          response: { decision: 'accept' },
        })
      }
      if (event.payload.type === 'turn.completed')
        await driver.shutdown('test' as never)
    }
  }

  const sent = (await readFile(clientLog, 'utf8'))
    .trim()
    .split('\n')
    .map((line) => JSON.parse(line))
  const params = (method: string) =>
    sent.find((message) => message.method === method)?.params
  // Sent although the session does not list it, and without a warning.
  assert.equal(params('session/set_model')?.modelId, 'copilot:gpt-6-luna')
  assert.equal(params('session/set_mode')?.modeId, 'accept_edits')
  assert.ok(!payloads.some((p) => p.type === 'warning.raised'))
  assert.deepEqual(
    payloads.flatMap((p) =>
      p.type === 'item.completed' && p.item.type === 'toolCall'
        ? [p.item.tool.name]
        : []
    ),
    ['read_file', 'patch']
  )
  const approval = payloads.find((p) => p.type === 'approval.requested')
  assert.equal(
    approval?.type === 'approval.requested' && approval.request.action.type === 'toolCall'
      ? approval.request.action.tool.name
      : undefined,
    'patch'
  )
  const completed = payloads.at(-1)
  assert.equal(
    completed?.type === 'turn.completed' && completed.turn.status,
    'completed'
  )
  const managedConfig = await readFile(
    path.join(scratch, 'home', 'hermes-home', 'config.yaml'),
    'utf8'
  )
  assert.match(managedConfig, /default: gpt-6-luna\n {2}api_mode: codex_responses/)
})

it('normalizes canonical hermes/<provider>/<native> ids to the native id', async (t) => {
  // Empty user Hermes home: bare ids would otherwise fall back to the Copilot login.
  const previousHermesHome = process.env.HERMES_HOME
  process.env.HERMES_HOME = await mkdtemp(path.join(os.tmpdir(), 'hermes-empty-home-'))
  t.after(() => {
    if (previousHermesHome === undefined) delete process.env.HERMES_HOME
    else process.env.HERMES_HOME = previousHermesHome
  })
  const cases: Array<[string, boolean, string]> = [
    ['hermes/copilot/copilot:gpt-6-luna', false, 'copilot:gpt-6-luna'],
    ['hermes/hermes/gpt-6-luna', false, 'gpt-6-luna'],
    ['hermes/hermes/gpt-6-luna', true, 'gpt-6-luna'],
    ['hermes/hermes/copilot/foo', true, 'copilot/foo'],
    ['hermes/hermes/github-copilot/foo', true, 'github-copilot/foo'],
    ['hermes/openrouter/openrouter:some-model', false, 'openrouter:some-model'],
    ['hermes/openrouter/openrouter:org/model', false, 'openrouter:org/model'],
    ['copilot:x', false, 'copilot:x'],
    ['copilot/x', false, 'copilot:x'],
    ['github-copilot/x', false, 'copilot:x'],
    ['x', false, 'x'],
    ['x', true, 'copilot:x'],
    ['hermes/copilot:x', false, 'copilot:x'],
  ]
  for (const [input, toCopilot, expected] of cases) {
    assert.equal(normalizeHermesModelId(input, toCopilot), expected, input)
  }
  assert.equal(stripHermesProviderPrefix('hermes/copilot/copilot:gpt-6-luna'), 'gpt-6-luna')
  assert.equal(isHermesCopilotModelRef('hermes/copilot/copilot:gpt-6-luna'), true)
  assert.equal(isHermesCopilotModelRef('hermes/hermes/gpt-6-luna'), false)
  assert.equal(isHermesCopilotModelRef('hermes/hermes/copilot/foo'), false)
  assert.equal(isHermesCopilotModelRef('hermes/hermes/github-copilot/foo'), false)
  assert.equal(stripHermesProviderPrefix('hermes/hermes/copilot/foo'), 'copilot/foo')
  // Bare id falls back to Copilot on the same empty home, so the false below is not vacuous.
  assert.equal(await hermesRoutesToCopilot({ model: 'gpt-6-luna', copilotToken: 'test' }), true)
  assert.equal(
    await hermesRoutesToCopilot({ model: 'hermes/hermes/gpt-6-luna', copilotToken: 'test' }),
    false
  )
})
