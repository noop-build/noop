import assert from 'node:assert/strict'
import { once } from 'node:events'
import { mkdtemp, rm } from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'
import { test } from 'node:test'
import WebSocket from 'ws'
import type {
  AgentApproval,
  AgentItem,
  AgentProtocolEvent,
  AgentThread,
  AgentTurn
} from '@noop-build/agent-runtime-contracts'
// The real phone-side protocol code (vendored Orca shared sources at the repo root).
import { createPairedE2EEClientHandshake } from '../../../../mobile/vendor/orca/shared/remote-runtime/e2ee/paired-e2ee-client-handshake'
import { NODE_PAIRED_E2EE_PRIMITIVES } from '../../../../mobile/vendor/orca/shared/remote-runtime/e2ee/node/paired-e2ee-node-primitives'
import { decodePairingOffer } from '../../../../mobile/vendor/orca/shared/remote-runtime/pairing/pairing'
import {
  NATIVE_CHAT_ROLES,
  NATIVE_CHAT_SOURCES,
  type NativeChatMessage
} from '../../../../mobile/vendor/orca/shared/native-chat/native-chat-types'
import { mergeNativeChatMessages } from '../../../../mobile/vendor/orca/shared/native-chat/native-chat-merge'
// (native-chat-interactive-prompt itself pulls a zod build this package cannot load; its approval
// card for a startup-menu envelope is exactly this parser's choices plus the envelope text.)
import { parseNativeChatStartupMenuEnvelope } from '../../../../mobile/vendor/orca/shared/native-chat/input/native-chat-approval-envelope'
import { buildNativeChatPasteBytes } from '../../../../mobile/vendor/orca/shared/native-chat/input/native-chat-paste-bytes'
import { buildAgentTuiClearInputForText } from '../../../../mobile/vendor/orca/shared/agent-launch/startup/agent-tui-input-clear'
import { readTerminalSendAcknowledgment } from '../../../../mobile/vendor/orca/shared/terminal/pty/lifecycle/terminal-send-acknowledgment'
import { parsePaneKey } from '../../../../mobile/vendor/orca/shared/workspace-layout/stable-pane-id'
import { resolveMobileNativeChat } from '../../../../mobile/src/session/native-chat/mobile-native-chat-eligibility'
import { applyMobileNativeChatStreamFrame } from '../../../../mobile/src/session/native-chat/transcript/mobile-native-chat-stream-frame'
import { createNativeChatMerger } from '../../../../mobile/vendor/orca/shared/native-chat/native-chat-merge'
import { deriveNativeChatStreamingText } from '../../../../mobile/vendor/orca/shared/native-chat/native-chat-streaming'
import { isInterruptedStatusMessage } from '../../../../mobile/vendor/orca/shared/native-chat/native-chat-types'
import { AGENT_SESSION_TURN_NOTICE_PRESENTATION } from '../../../../mobile/vendor/orca/shared/agent-session/journal/agent-session-turn-notice'
import { MobileCompanionServer } from './mobile-companion-server'
import { MobileSessionBridge, type MobileThreadDeps } from './mobile-session-bridge'

const fakeSafeStorage = {
  isEncryptionAvailable: () => true,
  encryptString: (value: string) => Buffer.from(`enc:${value}`, 'utf8'),
  decryptString: (value: Buffer) => value.toString('utf8').slice(4)
}

async function connect(endpoint: string, hostPublicKeyB64: string, deviceToken: string) {
  const handshake = createPairedE2EEClientHandshake({
    primitives: NODE_PAIRED_E2EE_PRIMITIVES,
    hostPublicKeyB64,
    framing: 'v2',
    transport: 'direct'
  })
  const socket = new WebSocket(endpoint)
  const inbox: string[] = []
  let closed = false
  let wake: (() => void) | null = null
  socket.on('message', (data) => {
    inbox.push(data.toString())
    wake?.()
  })
  socket.on('close', () => {
    closed = true
    wake?.()
  })
  const next = async (): Promise<string | null> => {
    while (inbox.length === 0 && !closed) {
      await new Promise<void>((resolve) => (wake = resolve))
    }
    return inbox.shift() ?? null
  }

  await once(socket, 'open')
  socket.send(handshake.helloText())
  const ready = await next()
  assert.ok(ready)
  assert.equal(handshake.acceptReadyText(ready), 'accepted')
  socket.send(await handshake.sealAuth({ kind: 'token', deviceToken }))
  const authFrame = await next()
  assert.ok(authFrame)
  const authPlaintext = handshake.channel.openText(authFrame)
  assert.ok(authPlaintext)
  const authReply = handshake.classifyAuthReply(authPlaintext)

  // After auth, frames are routed to per-request queues so streams and replies can interleave.
  const queues = new Map<string, Record<string, unknown>[]>()
  const pump = async () => {
    for (let frame = await next(); frame !== null; frame = await next()) {
      const plaintext = handshake.channel.openText(frame)
      assert.ok(plaintext)
      const response = JSON.parse(plaintext) as Record<string, unknown>
      const queue = queues.get(String(response.id)) ?? []
      queue.push(response)
      queues.set(String(response.id), queue)
      notify?.()
    }
  }
  let notify: (() => void) | null = null
  const pumping = authReply.kind === 'authenticated' ? pump() : Promise.resolve()
  const take = async (id: string) => {
    while (!queues.get(id)?.length) {
      assert.ok(!closed, `socket closed waiting for ${id}`)
      await new Promise<void>((resolve) => (notify = resolve))
    }
    return queues.get(id)!.shift()!
  }

  let nextId = 0
  const send = (method: string, params?: unknown) => {
    const id = `req-${nextId++}`
    socket.send(handshake.channel.sealText(JSON.stringify({ id, deviceToken, method, params })))
    return id
  }
  return {
    authReply,
    rpc: async (method: string, params?: unknown) => {
      const response = await take(send(method, params))
      assert.equal(response.ok, true, JSON.stringify(response.error))
      return response
    },
    /** Opens a stream; `next()` resolves each successive streamed result. */
    subscribe: (method: string, params?: unknown) => {
      const id = send(method, params)
      return {
        id,
        next: async () => {
          const response = await take(id)
          assert.equal(response.ok, true, JSON.stringify(response.error))
          assert.equal(response.streaming, true)
          return response.result as Record<string, unknown>
        }
      }
    },
    close: async () => {
      if (!closed) {
        socket.close()
        await once(socket, 'close')
      }
      await pumping
    }
  }
}

function createServer(stateDir: string) {
  return new MobileCompanionServer({
    hostKeyPath: path.join(stateDir, 'mobile-host-key.v1.enc'),
    devicesPath: path.join(stateDir, 'mobile-devices.json'),
    safeStorage: fakeSafeStorage,
    appVersion: '0.0.0-test',
    port: 0,
    getLanAddress: () => '127.0.0.1',
    listProjects: async () => [{ projectId: 'local-abc', root: '/tmp/proj', branch: 'main' }]
  })
}

test('mobile companion server pairs and serves RPCs to the real v2 client', async () => {
  const stateDir = await mkdtemp(path.join(os.tmpdir(), 'noop-mobile-companion-'))
  const server = createServer(stateDir)
  try {
    await server.initialize()
    assert.equal(server.getStatus().listening, null)

    const offer = decodePairingOffer((await server.createPairingOffer()).deepLink)
    assert.match(offer.deviceToken, /^[0-9a-f]{64}$/)
    assert.ok(server.getStatus().listening)

    const first = await connect(offer.endpoint, offer.publicKeyB64, offer.deviceToken)
    assert.deepEqual(first.authReply, { kind: 'authenticated' })

    const status = await first.rpc('status.get', { probe: true })
    assert.equal((status.result as { protocolVersion: number }).protocolVersion, 3)
    await first.close()

    const wrong = await connect(offer.endpoint, offer.publicKeyB64, 'f'.repeat(64))
    assert.equal(wrong.authReply.kind, 'rejected')
    assert.equal(wrong.authReply.kind === 'rejected' && wrong.authReply.type, 'e2ee_error')
    await wrong.close()

    assert.equal(server.getStatus().pendingOffer, null)
    assert.equal(server.getStatus().devices.length, 1)
    const second = await connect(offer.endpoint, offer.publicKeyB64, offer.deviceToken)
    assert.deepEqual(second.authReply, { kind: 'authenticated' })
    assert.equal((await second.rpc('status.get')).ok, true)
    await second.close()
  } finally {
    await server.stop()
    await rm(stateDir, { recursive: true, force: true })
  }
})

const A = 'thread_11111111-1111-4111-8111-111111111111'
const B = 'thread_22222222-2222-4222-8222-222222222222'
const C = 'thread_33333333-3333-4333-8333-333333333333'
const T = '2026-11-16T10:00:00.000Z'

function item(fields: Record<string, unknown>): AgentItem {
  return { status: 'completed', visibility: 'user', createdAt: T, ...fields } as AgentItem
}

function thread(threadId: string, projectId: string, recencyAt: string): AgentThread {
  return {
    threadId,
    projectId,
    title: `Thread ${threadId.slice(7, 8)}`,
    preview: '',
    lifecycle: 'active',
    status: { state: 'idle', blockers: [] },
    createdAt: T,
    updatedAt: recencyAt,
    recencyAt,
    capabilities: { acceptsDirectInput: true, canFork: false, canInterrupt: true, canSteer: true, canReview: false },
    turns: { data: [] }
  }
}

function fakeThreads(): Record<string, AgentThread> {
  const a = thread(A, 'local-abc', '2026-11-16T10:05:00.000Z')
  a.turns = {
    data: [
      {
        turnId: 'turn-a',
        threadId: A,
        status: 'completed',
        itemsView: 'full',
        startedAt: T,
        completedAt: T,
        items: [
          item({ type: 'userMessage', itemId: 'a-user', turnId: 'turn-a', content: [{ type: 'text', text: 'list files' }] }),
          item({ type: 'commandExecution', itemId: 'a-cmd', turnId: 'turn-a', command: 'ls', source: 'agent', actions: [], output: { preview: 'README.md', truncated: false }, exitCode: 0 }),
          item({
            type: 'fileChange',
            itemId: 'a-edit',
            turnId: 'turn-a',
            changes: [
              {
                path: { workspaceRef: 'w', relativePath: 'README.md' },
                changeKind: 'update',
                diff: { preview: '--- a/README.md\n+++ b/README.md\n@@ -1,1 +1,1 @@\n-old\n+new', truncated: false }
              }
            ]
          }),
          item({ type: 'agentMessage', itemId: 'a-reply', turnId: 'turn-a', text: 'Done.' })
        ]
      }
    ]
  }
  const b = thread(B, 'local-abc', '2026-11-16T10:09:00.000Z')
  b.turns = {
    data: [
      {
        turnId: 'turn-b',
        threadId: B,
        status: 'inProgress',
        itemsView: 'full',
        startedAt: T,
        items: [item({ type: 'userMessage', itemId: 'b-user', turnId: 'turn-b', content: [{ type: 'text', text: 'delete tmp' }] })]
      }
    ]
  }
  const c = thread(C, 'other-project', '2026-11-16T10:10:00.000Z')
  return { [A]: a, [B]: b, [C]: c }
}

const approvalB: AgentApproval = {
  approvalId: 'approval-b',
  threadId: B,
  turnId: 'turn-b',
  itemId: 'b-cmd',
  status: 'pending',
  requestedAt: T,
  action: { type: 'command', command: 'rm -rf tmp', actions: [] },
  choices: [
    { choiceId: 'deny', label: 'Deny', decision: 'deny', scope: 'once', interruptsTurn: false },
    { choiceId: 'allow', label: 'Allow once', decision: 'allow', scope: 'once', interruptsTurn: false }
  ]
}

function assertPhoneMessages(messages: NativeChatMessage[]) {
  for (const message of messages) {
    assert.equal(typeof message.id, 'string')
    assert.ok(NATIVE_CHAT_ROLES.includes(message.role), message.role)
    assert.ok(NATIVE_CHAT_SOURCES.includes(message.source), message.source)
    assert.ok(message.timestamp === null || typeof message.timestamp === 'number')
    assert.ok(message.blocks.length > 0)
    for (const block of message.blocks) {
      assert.ok(['text', 'tool-call', 'tool-result'].includes(block.type), block.type)
    }
  }
}

function fakeDeps(threads: Record<string, AgentThread>) {
  const watchers = new Map<string, (events: AgentProtocolEvent[]) => void>()
  const calls: unknown[][] = []
  const viewed: Record<string, string> = { [A]: T }
  const deps: MobileThreadDeps = {
    chatModels: () => ({ modelCatalog: [] }),
    chatRequest: async (method, params) => {
      calls.push([method, params])
      return { accepted: true }
    },
    listThreadIds: async () => Object.keys(threads),
    readThread: async (threadId) => structuredClone(threads[threadId]!),
    readEvents: async (threadId) => ({
      events:
        threadId === B
          ? [
              {
                schemaVersion: '1',
                eventId: 'e1',
                cursor: '1',
                occurredAt: T,
                threadId: B,
                event: { type: 'approval.changed', approval: approvalB }
              }
            ]
          : [],
      cursor: '1'
    }),
    watchThread: (threadId, _cursor, onEvents) => {
      watchers.set(threadId, onEvents)
      return () => watchers.delete(threadId)
    },
    startThread: async (...args) => {
      calls.push(['startThread', ...args])
      threads.thread_new = thread('thread_new', args[0], T)
      return 'thread_new'
    },
    drivers: () => ({ defaultDriverId: 'claude', driverIds: ['claude', 'codex', 'pi'] }),
    startTurn: async (...args) => void calls.push(['startTurn', ...args]),
    steerTurn: async (...args) => void calls.push(['steerTurn', ...args]),
    interruptTurn: async (...args) => void calls.push(['interruptTurn', ...args]),
    respondApproval: async (...args) => void calls.push(['respondApproval', ...args]),
    respondUserInput: async (...args) => void calls.push(['respondUserInput', ...args]),
    botSidebar: async () => ({
      bots: [
        { botId: 'alpha', name: 'Alpha', harness: 'claude', avatar: 'mint', createdAt: T },
        { botId: 'idle', name: 'Idle', harness: 'cursor', createdAt: '2026-11-01T00:00:00.000Z' },
        { botId: 'gone', name: 'Hidden', harness: 'codex', createdAt: T }
      ],
      threadBots: { [A]: 'alpha', [B]: 'alpha', [C]: 'gone' },
      sidebar: { hiddenBotIds: ['gone'], archivedThreadIds: {}, lastViewedAt: { ...viewed } },
      memberThreadIds: []
    }),
    lastViewedAt: async () => ({ ...viewed }),
    markThreadViewed: async (threadId, stamp) => {
      calls.push(['markThreadViewed', threadId, stamp])
      viewed[threadId] = stamp
    },
    startBotChat: async (...args) => {
      calls.push(['startBotChat', ...args])
      threads.thread_bot = thread('thread_bot', 'local-abc', T)
      return 'thread_bot'
    },
    botHarnesses: () => [
      { id: 'claude', label: 'Claude Code' },
      { id: 'codex', label: 'Codex' }
    ],
    createBot: async (input) => {
      calls.push(['createBot', input])
      return { botId: 'new-bot', name: input.name || 'New bot' }
    }
  }
  return { deps, watchers, calls }
}

test('mobile session bridge shows Noop threads as native-chat tabs', async () => {
  const stateDir = await mkdtemp(path.join(os.tmpdir(), 'noop-mobile-companion-'))
  const server = createServer(stateDir)
  const threads = fakeThreads()
  // A Codex account ref: thread A runs on the Codex driver.
  threads[A]!.accountRef = 'acct-codex-1'
  const { deps, watchers, calls } = fakeDeps(threads)
  new MobileSessionBridge({ server, deps })
  try {
    await server.initialize()
    const offer = decodePairingOffer((await server.createPairingOffer()).deepLink)
    const phone = await connect(offer.endpoint, offer.publicKeyB64, offer.deviceToken)

    const ps = await phone.rpc('worktree.ps')
    const rows = (ps.result as { worktrees: Record<string, unknown>[] }).worktrees
    assert.deepEqual(
      rows.map((row) => [row.worktreeId, row.repoId, row.branch, row.path]),
      [
        ['local-abc::/tmp/proj', 'local-abc', 'main', '/tmp/proj']
      ]
    )
    const repos = (await phone.rpc('repo.list')).result as { repos: Record<string, unknown>[] }
    assert.deepEqual(repos.repos.map((repo) => [repo.id, repo.connectionId]), [['local-abc', null]])

    // The embedded workspace gets the real harness and sends structured answers without TUI encoding.
    const opened = (await phone.rpc('chat.open', { threadId: A })).result as { harness: string }
    assert.equal(opened.harness, 'codex')
    const events = phone.subscribe('chat.subscribe', { threadId: A, cursor: '1' })
    assert.equal((await events.next()).type, 'ready')
    const event: AgentProtocolEvent = {
      schemaVersion: '1', eventId: 'e2', cursor: '2', occurredAt: T, threadId: A,
      event: { type: 'item.changed', item: threads[A]!.turns!.data[0]!.items[1]! }
    }
    watchers.get(A)!([event])
    assert.deepEqual(await events.next(), { type: 'batch', events: [event], cursor: '2' })
    await phone.rpc('chat.unsubscribe', { subscriptionId: events.id })
    assert.equal(watchers.has(A), false)
    const input = { inputRequestId: 'question', answers: { task: ['first', 'second'], note: ['free text'] } }
    await phone.rpc('chat.request', { threadId: A, method: 'user-input/respond', input })
    assert.deepEqual(calls.pop(), ['user-input/respond', { ...input, threadId: A }])
    await assert.rejects(phone.rpc('chat.request', { threadId: A, method: 'thread/close' }), /Unsupported chat action/)

    // One tab per thread of this project, newest first; each reads as a chat of its driver's agent.
    const worktree = 'id:local-abc::/tmp/proj'
    const tabsStream = phone.subscribe('session.tabs.subscribe', { worktree })
    const snapshot = await tabsStream.next()
    assert.equal(snapshot.type, 'snapshot')
    assert.equal((await tabsStream.next()).type, 'updated')
    const tabs = snapshot.tabs as Array<Record<string, any>>
    assert.deepEqual(tabs.map((tab) => tab.id), [B, A])
    for (const tab of tabs) {
      assert.deepEqual(resolveMobileNativeChat(tab as never, false), {
        agent: tab.id === A ? 'codex' : 'claude',
        sessionId: tab.id,
        transcriptPath: null,
        agentConfirmed: true,
        sessionLive: true
      })
      assert.ok(parsePaneKey(tab.agentStatus.paneKey))
      assert.equal(tab.terminal, `thread:${tab.id}`)
    }
    const [tabB, tabA] = tabs
    assert.equal(tabA!.agentStatus.state, 'done')
    assert.equal(tabA!.agentStatus.lastAssistantMessage, 'Done.')
    assert.equal(tabB!.agentStatus.state, 'blocked')
    const envelope = tabB!.agentStatus.interactivePrompt as string
    const menu = parseNativeChatStartupMenuEnvelope(envelope)
    assert.deepEqual(menu?.choices.map((choice) => choice.label), ['Deny', 'Allow once'])

    // Transcript snapshot, then an item update re-sent under the same message id.
    const chat = phone.subscribe('nativeChat.subscribe', {
      agent: 'claude',
      sessionId: A,
      limit: 40,
      subscriptionId: 'chat-1'
    })
    const chatSnapshot = await chat.next()
    assert.equal(chatSnapshot.type, 'snapshot')
    const messages = chatSnapshot.messages as NativeChatMessage[]
    assertPhoneMessages(messages)
    assert.deepEqual(
      messages.map((message) => [message.id, message.role, message.blocks[0]!.type]),
      [
        ['a-user', 'user', 'text'],
        ['a-cmd', 'assistant', 'tool-call'],
        ['a-cmd:result', 'tool', 'tool-result'],
        ['a-edit', 'assistant', 'tool-call'],
        ['a-edit:result', 'tool', 'tool-result'],
        ['a-reply', 'assistant', 'text']
      ]
    )
    const editResult = messages[4]!.blocks[0]
    assert.equal(editResult?.type === 'tool-result' && editResult.editPatch?.hunks[0]?.lines.length, 2)
    assert.deepEqual(chatSnapshot.lifecycle, { state: 'completed', turnId: 'turn-a', timestamp: Date.parse(T) })

    watchers.get(A)!([
      {
        schemaVersion: '1',
        eventId: 'e2',
        cursor: '2',
        occurredAt: T,
        threadId: A,
        event: { type: 'item.changed', item: item({ type: 'agentMessage', itemId: 'a-reply', turnId: 'turn-a', text: 'Done, all files listed.' }) }
      }
    ])
    const appended = await chat.next()
    assert.equal(appended.type, 'appended')
    const merged = mergeNativeChatMessages(messages, appended.messages as NativeChatMessage[])
    assert.equal(merged.length, messages.length)
    assert.deepEqual(merged.at(-1)!.blocks, [{ type: 'text', text: 'Done, all files listed.' }])

    // The phone's send sequence: draft read, input clear, then the pasted body with Enter.
    const draft = await phone.rpc('terminal.read', { terminal: `thread:${A}`, screen: true, limit: 1 })
    assert.equal((draft.result as { terminal: { draft: string } }).terminal.draft, '')
    await phone.rpc('terminal.send', { terminal: `thread:${A}`, text: buildAgentTuiClearInputForText(''), enter: false })
    const sent = await phone.rpc('terminal.send', {
      terminal: `thread:${A}`,
      text: buildNativeChatPasteBytes('hello\nworld'),
      enter: true
    })
    assert.equal(readTerminalSendAcknowledgment(sent.result), 'accepted')
    assert.equal(calls[0]![0], 'startTurn')
    assert.deepEqual(calls[0]!.slice(1, 3), [A, 'hello\nworld'])

    // Stop: a lone Escape interrupts the active turn.
    await phone.rpc('terminal.send', { terminal: `thread:${B}`, text: '\x1b' })
    assert.deepEqual(calls[1]!.slice(0, 3), ['interruptTurn', B, 'turn-b'])

    // Approval card: the second choice is one Down then Return, echoed with its envelope.
    const answer = await phone.rpc('terminal.send', {
      terminal: `thread:${B}`,
      text: menu!.choices[1]!.send,
      enter: false,
      requireWriteSettlement: true,
      requireStartupDialog: envelope
    })
    assert.equal(readTerminalSendAcknowledgment(answer.result), 'accepted')
    assert.deepEqual(calls[2]!.slice(0, 4), ['respondApproval', B, 'approval-b', 'allow'])

    // The New Tab sheet offers the chat-capable drivers; the picked one starts the thread.
    assert.deepEqual((await phone.rpc('preflight.detectAgents')).result, ['claude', 'codex'])
    await phone.rpc('session.tabs.createTerminal', { worktree, agent: 'codex', clientMutationId: 'new-1' })
    assert.deepEqual(calls[3], ['startThread', 'local-abc', 'new-1', 'codex'])

    // Watchers are disposed once the server sees the socket close.
    await phone.close()
    for (let tries = 0; watchers.size > 0 && tries < 50; tries += 1) {
      await new Promise((resolve) => setTimeout(resolve, 10))
    }
    assert.equal(watchers.size, 0)
  } finally {
    await server.stop()
    await rm(stateDir, { recursive: true, force: true })
  }
})

test('mobile session bridge keeps the live chat and tab status in step with each turn', async () => {
  const stateDir = await mkdtemp(path.join(os.tmpdir(), 'noop-mobile-companion-'))
  const server = createServer(stateDir)
  const threads = fakeThreads()
  const { deps, watchers } = fakeDeps(threads)
  new MobileSessionBridge({ server, deps })
  let eventId = 10
  const emit = (...events: AgentProtocolEvent['event'][]) =>
    watchers.get(A)!(
      events.map((event) => ({
        schemaVersion: '1',
        eventId: `e${eventId}`,
        cursor: String(eventId++),
        occurredAt: T,
        threadId: A,
        event
      }))
    )
  const user = (itemId: string, turnId: string, text: string) =>
    item({ type: 'userMessage', itemId, turnId, content: [{ type: 'text', text }] })
  const turn = (turnId: string, status: AgentTurn['status'], items: AgentItem[], extra = {}): AgentTurn => ({
    turnId,
    threadId: A,
    status,
    itemsView: 'full',
    startedAt: '2026-11-16T10:20:00.000Z',
    items,
    ...extra
  })
  try {
    await server.initialize()
    const offer = decodePairingOffer((await server.createPairingOffer()).deepLink)
    const phone = await connect(offer.endpoint, offer.publicKeyB64, offer.deviceToken)
    const tabsStream = phone.subscribe('session.tabs.subscribe', { worktree: 'id:local-abc::/tmp/proj' })
    assert.equal((await tabsStream.next()).type, 'snapshot')
    assert.equal((await tabsStream.next()).type, 'updated')
    /** The next `updated` frame's status for tab A. */
    const nextTabA = async () => {
      const frame = await tabsStream.next()
      assert.equal(frame.type, 'updated')
      return (frame.tabs as Array<Record<string, any>>).find((tab) => tab.id === A)!.agentStatus
    }

    // The phone's own frame handling over a merger, as use-mobile-native-chat-session runs it.
    const chat = phone.subscribe('nativeChat.subscribe', { agent: 'claude', sessionId: A, limit: 40 })
    const merger = createNativeChatMerger()
    let lifecycle: unknown
    const applyNext = async () => {
      const frame = await chat.next()
      const applied = applyMobileNativeChatStreamFrame({
        merger,
        frame: frame as never,
        limit: 2000,
        replaceSnapshot: frame.type === 'snapshot'
      })
      assert.equal(applied.kind, 'messages')
      if (frame.lifecycle) lifecycle = frame.lifecycle
      return frame.type
    }
    assert.equal(await applyNext(), 'snapshot')
    const userIds = () => merger.list.filter((message) => message.role === 'user').map((message) => message.id)

    // Second turn: the runtime's provisional user item, then the provider's own replacing it.
    emit({ type: 'turn.changed', turn: turn('turn-2', 'inProgress', [user('item_user_39aebbbd', 'turn-2', 'count to 200')]) })
    assert.equal(await applyNext(), 'appended')
    const working = await nextTabA()
    assert.equal(working.state, 'working')
    assert.equal(working.stateStartedAt, Date.parse('2026-11-16T10:20:00.000Z'))
    // No earlier turn's reply stands in as the new turn's live preview.
    assert.equal(working.lastAssistantMessage, undefined)
    assert.equal(
      deriveNativeChatStreamingText({ messages: merger.list, previewText: working.lastAssistantMessage, working: true }),
      null
    )
    assert.deepEqual(lifecycle, { state: 'working', turnId: 'turn-2', timestamp: Date.parse('2026-11-16T10:20:00.000Z') })

    const realUser = user('01a1e1a5-0000-4000-8000-000000000000', 'turn-2', 'count to 200')
    emit({ type: 'turn.changed', turn: turn('turn-2', 'inProgress', [realUser]) })
    assert.equal(await applyNext(), 'replacement')
    assert.deepEqual(userIds(), ['a-user', realUser.itemId])

    emit({ type: 'item.changed', item: item({ type: 'agentMessage', itemId: 'reply-2', turnId: 'turn-2', text: '1 2 3' }) })
    assert.equal(await applyNext(), 'appended')
    assert.equal((await nextTabA()).lastAssistantMessage, '1 2 3')

    emit({
      type: 'turn.changed',
      turn: turn('turn-2', 'completed', [], { completedAt: '2026-11-16T10:21:00.000Z' })
    })
    assert.equal(await applyNext(), 'appended')
    assert.deepEqual(lifecycle, { state: 'completed', turnId: 'turn-2', timestamp: Date.parse('2026-11-16T10:21:00.000Z') })
    const done = await nextTabA()
    assert.equal(done.state, 'done')
    assert.equal(done.interrupted, undefined)
    assert.deepEqual(
      merger.list.map((message) => message.id),
      ['a-user', 'a-cmd', 'a-cmd:result', 'a-edit', 'a-edit:result', 'a-reply', realUser.itemId, 'reply-2']
    )

    // An interrupted turn closes with the phone's own interruption marker, live and on re-open.
    emit({ type: 'turn.changed', turn: turn('turn-3', 'inProgress', [user('u3', 'turn-3', 'go')]) })
    assert.equal(await applyNext(), 'appended')
    assert.equal((await nextTabA()).state, 'working')
    emit({ type: 'turn.changed', turn: turn('turn-3', 'interrupted', [], { completedAt: '2026-11-16T10:22:00.000Z' }) })
    assert.equal(await applyNext(), 'appended')
    assert.ok(isInterruptedStatusMessage(merger.list.at(-1)!))
    // A turn notice, which the phone's settled-turn fold never tucks behind "Worked for".
    const notice = merger.list.at(-1)!.blocks[0]
    assert.equal(notice?.type === 'text' && notice.presentation, AGENT_SESSION_TURN_NOTICE_PRESENTATION)
    assert.deepEqual(lifecycle, { state: 'interrupted', turnId: 'turn-3', timestamp: Date.parse('2026-11-16T10:22:00.000Z') })
    const interrupted = await nextTabA()
    assert.equal(interrupted.state, 'done')
    assert.equal(interrupted.interrupted, true)

    // A failed turn shows the desktop's failure line as an error notice.
    emit({ type: 'turn.changed', turn: turn('turn-4', 'inProgress', [user('u4', 'turn-4', 'again')]) })
    assert.equal(await applyNext(), 'appended')
    assert.equal((await nextTabA()).state, 'working')
    emit({
      type: 'turn.changed',
      turn: turn('turn-4', 'failed', [], {
        completedAt: '2026-11-16T10:23:00.000Z',
        error: { code: 'cli_nonzero_exit', message: 'exit 1', category: 'execution', retryable: false }
      })
    })
    assert.equal(await applyNext(), 'appended')
    const failure = merger.list.at(-1)!
    assert.equal(failure.role, 'system')
    // (native-chat-notice pulls the same unloadable zod build; its nativeChatNoticeLook draws a
    // text block with tone 'error' as an error line.)
    assert.deepEqual(failure.blocks, [
      { type: 'text', text: 'Turn failed (cli_nonzero_exit)\nexit 1', tone: 'error' }
    ])
    assert.equal((await nextTabA()).state, 'done')

    // Re-opening reads the same rows the live stream left on the phone.
    const reread = (await phone.rpc('nativeChat.readSession', { sessionId: A, limit: 40 })).result as {
      messages: NativeChatMessage[]
    }
    assertPhoneMessages(reread.messages)
    assert.deepEqual(
      reread.messages.map((message) => message.id),
      merger.list.map((message) => message.id)
    )
    await phone.close()
  } finally {
    await server.stop()
    await rm(stateDir, { recursive: true, force: true })
  }
})

test('mobile session bridge lists, creates, and starts chats with desktop bots', async () => {
  const stateDir = await mkdtemp(path.join(os.tmpdir(), 'noop-mobile-companion-'))
  const server = createServer(stateDir)
  const { deps, calls } = fakeDeps(fakeThreads())
  new MobileSessionBridge({ server, deps })
  try {
    await server.initialize()
    const offer = decodePairingOffer((await server.createPairingOffer()).deepLink)
    const phone = await connect(offer.endpoint, offer.publicKeyB64, offer.deviceToken)

    const listed = (await phone.rpc('bots.list', {})).result as {
      bots: Record<string, unknown>[]
      harnesses: unknown
    }
    assert.deepEqual(listed.harnesses, [
      { id: 'claude', label: 'Claude Code' },
      { id: 'codex', label: 'Codex' }
    ])
    // The hidden bot is left out; the chat waiting on an approval is the one the row opens.
    assert.deepEqual(listed.bots, [
      {
        botId: 'alpha',
        name: 'Alpha',
        harness: 'claude',
        palette: 'mint',
        latestAt: '2026-11-16T10:09:00.000Z',
        preview: 'delete tmp',
        needsYou: 'Run command: rm -rf tmp',
        running: true,
        unread: true,
        chat: { worktreeId: 'local-abc::/tmp/proj', tabId: B }
      },
      {
        botId: 'idle',
        name: 'Idle',
        harness: 'cursor',
        palette: listed.bots[1]!.palette,
        latestAt: '2026-11-01T00:00:00.000Z',
        preview: '',
        needsYou: null,
        running: false,
        unread: false,
        chat: null
      }
    ])

    const started = (await phone.rpc('bots.startChat', { botId: 'idle', clientMutationId: 'm-1' })).result
    assert.deepEqual(started, { worktreeId: 'local-abc::/tmp/proj', tabId: 'thread_bot' })
    assert.deepEqual(calls.at(-1), ['startBotChat', 'idle', 'm-1'])
    const tabs = (await phone.rpc('session.tabs.list', { worktree: 'id:local-abc::/tmp/proj' })).result as {
      tabs: Array<{ id: string }>
    }
    assert.ok(tabs.tabs.some((tab) => tab.id === 'thread_bot'))

    // A new bot gets a trimmed name and a palette no listed bot uses (mint is Alpha's).
    const created = await phone.rpc('bots.create', { name: '  Scout ', harness: 'codex', clientMutationId: 'm-2' })
    assert.deepEqual(created.result, { botId: 'new-bot', name: 'Scout' })
    const [kind, input] = calls.at(-1) as [string, { name: string; harness: string; avatar: string }]
    assert.equal(kind, 'createBot')
    assert.equal(input.name, 'Scout')
    assert.equal(input.harness, 'codex')
    assert.notEqual(input.avatar, 'mint')
    assert.notEqual(input.avatar, listed.bots[1]!.palette)
    // A blank or missing name is passed on empty (the desktop picks the default name).
    await phone.rpc('bots.create', { name: '   ', harness: 'codex', clientMutationId: 'm-3' })
    assert.equal((calls.at(-1) as [string, { name: string }])[1].name, '')
    await phone.rpc('bots.create', { harness: 'codex', clientMutationId: 'm-4' })
    assert.equal((calls.at(-1) as [string, { name: string }])[1].name, '')
    // A harness this desktop cannot run is refused before the daemon is asked.
    await assert.rejects(phone.rpc('bots.create', { name: 'Ghost', harness: 'cursor' }), /not available/)
    assert.equal(calls.filter((call) => call[0] === 'createBot').length, 3)
    await phone.close()
  } finally {
    await server.stop()
    await rm(stateDir, { recursive: true, force: true })
  }
})

test('mobile session bridge opens a bot on its unread chat and marks chats viewed from the phone', async () => {
  const stateDir = await mkdtemp(path.join(os.tmpdir(), 'noop-mobile-companion-'))
  const server = createServer(stateDir)
  const { deps, calls } = fakeDeps(fakeThreads())
  // No pending approval: the newest chat (B, never viewed, so read) loses to the unread one (A).
  deps.readEvents = async () => ({ events: [], cursor: '1' })
  new MobileSessionBridge({ server, deps })
  try {
    await server.initialize()
    const offer = decodePairingOffer((await server.createPairingOffer()).deepLink)
    const phone = await connect(offer.endpoint, offer.publicKeyB64, offer.deviceToken)
    const alpha = async () =>
      ((await phone.rpc('bots.list', {})).result as { bots: Array<{ botId: string; unread: boolean; chat: { tabId: string } }> })
        .bots.find((bot) => bot.botId === 'alpha')!
    const unreadTabs = async () =>
      ((await phone.rpc('session.tabs.list', { worktree: 'id:local-abc::/tmp/proj' })).result as {
        tabs: Array<{ id: string; unread?: boolean }>
      }).tabs.filter((tab) => tab.unread).map((tab) => tab.id)

    assert.deepEqual(await alpha().then((bot) => [bot.unread, bot.chat.tabId]), [true, A])
    assert.deepEqual(await unreadTabs(), [A])

    await phone.rpc('bots.markChatViewed', { threadId: A })
    const [kind, threadId, stamp] = calls.at(-1) as [string, string, string]
    assert.deepEqual([kind, threadId], ['markThreadViewed', A])
    assert.ok(Date.parse(stamp) > Date.parse('2026-11-16T10:05:00.000Z'))
    assert.deepEqual(await unreadTabs(), [])
    assert.deepEqual(await alpha().then((bot) => [bot.unread, bot.chat.tabId]), [false, B])

    // Viewing it again with no new activity writes nothing.
    await phone.rpc('bots.markChatViewed', { threadId: A })
    assert.equal(calls.filter((call) => call[0] === 'markThreadViewed').length, 1)
    await phone.close()
  } finally {
    await server.stop()
    await rm(stateDir, { recursive: true, force: true })
  }
})
