import assert from 'node:assert/strict'
import test from 'node:test'
import type { UIMessage } from 'ai'
import {
  chatMessageBlocks,
  chatStatusView,
  chatThinkingPlacement,
  chatToolName,
  chatToolView,
  type ChatMessageBlock,
} from './chat-message-model'
import {
  assistantFull,
  assistantStreaming,
  toolStateParts,
  userWithFiles,
} from './stories/chat-fixtures'

test('message blocks keep content order, gather sources last, skip step-start and custom', () => {
  const blocks = chatMessageBlocks(assistantFull)
  assert.deepEqual(
    blocks.map((b) => b.kind),
    ['steps', 'tool', 'text', 'data', 'data', 'sources'],
  )
  const sources = blocks.at(-1)
  assert.equal(sources?.kind === 'sources' && sources.parts.length, 2)
  const data = blocks.filter((b) => b.kind === 'data').map((b) => b.kind === 'data' && b.name)
  assert.deepEqual(data, ['appointment', 'progress'])
})

test('file parts are images by media type', () => {
  const files = chatMessageBlocks(userWithFiles).filter((b) => b.kind === 'file')
  assert.deepEqual(
    files.map((b) => b.kind === 'file' && b.image),
    [true, false],
  )
})

test('streaming text and reasoning are marked streaming', () => {
  const [steps, text] = chatMessageBlocks(assistantStreaming)
  assert.equal(steps?.kind === 'steps' && steps.items[0]?.kind === 'reasoning' && steps.items[0].streaming, true)
  assert.equal(text?.kind === 'text' && text.streaming, true)
})

test('empty text parts render nothing', () => {
  const message: UIMessage = { id: 'e', role: 'assistant', parts: [{ type: 'text', text: '' }, { type: 'step-start' }] }
  assert.deepEqual(chatMessageBlocks(message), [])
})

test('tool names come from the part type or the dynamic tool name', () => {
  assert.equal(chatToolName(toolStateParts.approvalRequested), 'bookAppointment')
  assert.equal(chatToolName(toolStateParts.dynamic), 'lookup_stock')
})

test('every tool state maps to a default view', () => {
  const p = toolStateParts
  assert.deepEqual(chatToolView(p.inputStreaming), { kind: 'running', streamingInput: true })
  assert.deepEqual(chatToolView(p.inputAvailable), { kind: 'running', streamingInput: false })
  assert.deepEqual(chatToolView(p.approvalRequested), {
    kind: 'approval',
    approvalId: 'approval-1',
    reason: 'Books a 30-minute slot with Dr Lee.',
  })
  assert.deepEqual(chatToolView(p.approvalAutomatic), { kind: 'running', streamingInput: false })
  assert.deepEqual(chatToolView(p.approvalRespondedApproved), { kind: 'running', streamingInput: false })
  assert.deepEqual(chatToolView(p.approvalRespondedDenied), { kind: 'denied', reason: 'Patient prefers Friday.' })
  assert.deepEqual(chatToolView(p.outputAvailable), { kind: 'output', preliminary: false })
  assert.deepEqual(chatToolView(p.outputPreliminary), { kind: 'output', preliminary: true })
  assert.deepEqual(chatToolView(p.outputError), { kind: 'error', errorText: 'No mobile number on file.' })
  assert.deepEqual(chatToolView(p.outputDenied), { kind: 'denied', reason: 'Wrong practitioner.' })
})

const shape = (blocks: ChatMessageBlock[]) =>
  blocks.map((b) => (b.kind === 'steps' ? `steps(${b.items.map((item) => item.kind).join(',')})` : b.kind))

const isSearch = ({ toolName }: { toolName: string }) => toolName === 'searchPatients'

test('reasoning and step tools share a run; a non-step tool or text ends it', () => {
  const message: UIMessage = {
    id: 'r',
    role: 'assistant',
    parts: [
      { type: 'reasoning', text: 'Find her first.', state: 'done' },
      { type: 'step-start' },
      toolStateParts.outputAvailable,
      toolStateParts.approvalRequested,
      toolStateParts.inputAvailable,
      { type: 'text', text: 'Done.', state: 'done' },
      { type: 'reasoning', text: 'Anything else?', state: 'done' },
    ],
  }
  assert.deepEqual(shape(chatMessageBlocks(message, { isStep: isSearch })), [
    'steps(reasoning,tool)',
    'tool',
    'steps(tool)',
    'text',
    'steps(reasoning)',
  ])
  // Without isStep every tool stays a card.
  assert.deepEqual(shape(chatMessageBlocks(message)), ['steps(reasoning)', 'tool', 'tool', 'tool', 'text', 'steps(reasoning)'])
})

test('the thinking step joins a trailing run, else starts one, and sources stay last', () => {
  const trailing: UIMessage = { id: 't', role: 'assistant', parts: [toolStateParts.outputAvailable] }
  assert.deepEqual(shape(chatMessageBlocks(trailing, { isStep: isSearch, thinking: true })), ['steps(tool,thinking)'])
  const afterText: UIMessage = { id: 'x', role: 'assistant', parts: [{ type: 'text', text: 'Hi', state: 'done' }] }
  assert.deepEqual(shape(chatMessageBlocks(afterText, { thinking: true })), ['text', 'steps(thinking)'])
  assert.deepEqual(shape(chatMessageBlocks(assistantFull, { isStep: isSearch, thinking: true })), [
    'steps(reasoning,tool)',
    'text',
    'data',
    'data',
    'steps(thinking)',
    'sources',
  ])
})

test('thinking placement: none when idle or failed, its own row after a user message, else the last message unless live', () => {
  const user: UIMessage = { id: 'u', role: 'user', parts: [{ type: 'text', text: 'hi' }] }
  const reply = (parts: UIMessage['parts']): UIMessage => ({ id: 'a', role: 'assistant', parts })
  assert.equal(chatThinkingPlacement('ready', [user]), 'none')
  assert.equal(chatThinkingPlacement('submitted', [user], new Error('x')), 'none')
  assert.equal(chatThinkingPlacement('submitted', []), 'after-messages')
  assert.equal(chatThinkingPlacement('submitted', [user]), 'after-messages')
  assert.equal(chatThinkingPlacement('streaming', [user, reply([{ type: 'step-start' }])]), 'last-message')
  assert.equal(chatThinkingPlacement('streaming', [user, assistantStreaming]), 'none')
  assert.equal(chatThinkingPlacement('streaming', [user, reply([toolStateParts.inputStreaming])]), 'none')
  assert.equal(chatThinkingPlacement('streaming', [user, reply([toolStateParts.approvalAutomatic])]), 'none')
  assert.equal(chatThinkingPlacement('streaming', [user, reply([toolStateParts.approvalRespondedApproved])]), 'none')
  assert.equal(chatThinkingPlacement('streaming', [user, reply([toolStateParts.outputAvailable])]), 'last-message')
  assert.equal(chatThinkingPlacement('submitted', [user, reply([toolStateParts.approvalRequested])]), 'last-message')
})

test('status: error wins, otherwise idle', () => {
  assert.deepEqual(chatStatusView('streaming'), { kind: 'idle' })
  assert.deepEqual(chatStatusView('ready'), { kind: 'idle' })
  assert.deepEqual(chatStatusView('error', new Error('Network down')), { kind: 'error', message: 'Network down' })
  assert.deepEqual(chatStatusView('error'), { kind: 'error', message: 'Something went wrong.' })
})
