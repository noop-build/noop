import type {
  AgentItem,
  AgentItemDelta,
  AgentProtocolEventPayload,
  AgentThread,
  AgentTurn,
  CanonicalRuntimeAgentEventPayload,
} from './canonical-model.js'

/**
 * Folds one driver event into a thread's thread/turn/item state, mutating
 * `thread` in place. Returns the protocol events describing what changed, or
 * `undefined` when the event is not thread/turn/item state (approvals, user
 * input, usage, warnings, ...), which the caller handles itself.
 */
export function applyAgentEvent(
  thread: AgentThread,
  payload: CanonicalRuntimeAgentEventPayload
): AgentProtocolEventPayload[] | undefined {
  if (payload.type === 'thread.started') {
    thread.status = { state: 'idle', blockers: [] }
    thread.updatedAt = new Date().toISOString()
    return [{ type: 'thread.changed', thread }]
  }
  if (payload.type === 'thread.statusChanged') {
    thread.status = payload.status
    thread.updatedAt = new Date().toISOString()
    return [{ type: 'thread.changed', thread }]
  }
  if (payload.type === 'thread.metadataChanged') {
    if (payload.accountRef !== undefined) thread.accountRef = payload.accountRef
    if (payload.title !== undefined) thread.title = payload.title
    if (payload.git !== undefined) thread.git = payload.git
    if (payload.goal === null) delete thread.goal
    else if (payload.goal !== undefined) thread.goal = payload.goal
    if (payload.reasoningEffort !== undefined) thread.reasoningEffort = payload.reasoningEffort
    thread.updatedAt = new Date().toISOString()
    return [{ type: 'thread.changed', thread }]
  }
  if (payload.type === 'thread.closed') {
    thread.status = { state: 'closed', blockers: [] }
    thread.updatedAt = new Date().toISOString()
    return [{ type: 'thread.changed', thread }]
  }
  if (
    payload.type === 'turn.started' ||
    payload.type === 'turn.completed'
  ) {
    const turn: AgentTurn = {
      ...payload.turn,
      threadId: thread.threadId,
    }
    // Not every Driver reports turn timing (Codex does not); stamp it here
    // so the transcript can show how long the turn ran.
    const observedAt = new Date().toISOString()
    if (payload.type === 'turn.started') turn.startedAt ??= observedAt
    else turn.completedAt ??= observedAt
    upsertTurn(thread, turn)
    // Report the merged turn so the accumulated items survive in the event.
    const currentTurn = ensureTurn(thread, turn.turnId)
    thread.status =
      payload.type === 'turn.started'
        ? { state: 'active', blockers: [] }
        : {
            state: turn.status === 'failed' ? 'systemError' : 'idle',
            blockers: [],
            ...(turn.error ? { error: turn.error } : {}),
          }
    thread.updatedAt = new Date().toISOString()
    thread.recencyAt = thread.updatedAt
    return [
      { type: 'turn.changed', turn: currentTurn },
      { type: 'thread.changed', thread },
    ]
  }
  if (
    payload.type === 'item.started' ||
    payload.type === 'item.updated' ||
    payload.type === 'item.completed'
  ) {
    const turn = ensureTurn(thread, payload.item.turnId)
    if (payload.item.type === 'userMessage') {
      // The Driver echoes the turn's input as its own native item. `turn/start`
      // records exactly one optimistic `item_user_*` placeholder per turn, so
      // the turn's first native userMessage is that echo: match by identity,
      // not content (parts are rewritten on the way through the Driver).
      const isNative = (item: AgentItem) => !item.itemId.startsWith('item_user_')
      const echoedInput = turn.items.findIndex(
        (item) => item.type === 'userMessage' && !isNative(item)
      )
      const firstNativeUserMessage = !turn.items.some(
        (item) => item.type === 'userMessage' && isNative(item) && item.itemId !== payload.item.itemId
      )
      if (echoedInput !== -1 && isNative(payload.item) && firstNativeUserMessage) {
        turn.items.splice(echoedInput, 1)
        upsertItem(turn, payload.item)
        return [{ type: 'turn.changed', turn }]
      }
    }
    upsertItem(turn, payload.item)
    return [{ type: 'item.changed', item: payload.item }]
  }
  if (payload.type === 'item.delta') {
    const item = findItem(thread, payload.itemId)
    if (!item) {
      return [
        {
          type: 'warning.raised',
          warning: {
            code: 'item_delta_without_snapshot',
            message: `Item delta ${payload.itemId} arrived before its snapshot.`,
            severity: 'error',
            recoverable: true,
          },
        },
      ]
    }
    applyItemDelta(item, payload.delta)
    return [{ type: 'item.changed', item }]
  }
  if (payload.type === 'turn.planUpdated') {
    const turn = ensureTurn(thread, payload.plan.turnId)
    upsertItem(turn, payload.plan)
    return [{ type: 'item.changed', item: payload.plan }]
  }
  return undefined
}

export function applyItemDelta(item: AgentItem, delta: AgentItemDelta) {
  if (delta.type === 'messageText' && item.type === 'agentMessage') {
    item.text += delta.text
    return
  }
  if (delta.type === 'planText' && item.type === 'plan') {
    item.text += delta.text
    return
  }
  if (
    delta.type === 'reasoningSummaryText' &&
    item.type === 'reasoning'
  ) {
    const index = delta.summaryIndex ?? Math.max(0, item.summary.length - 1)
    item.summary[index] = `${item.summary[index] ?? ''}${delta.text}`
    return
  }
  if (
    delta.type === 'reasoningSummaryPartAdded' &&
    item.type === 'reasoning'
  ) {
    item.summary[delta.summaryIndex] ??= ''
    return
  }
  if (delta.type === 'reasoningText' && item.type === 'reasoning') {
    const index = delta.contentIndex ?? Math.max(0, item.content.length - 1)
    item.content[index] = `${item.content[index] ?? ''}${delta.text}`
    return
  }
  if (
    (delta.type === 'commandOutput' ||
      delta.type === 'terminalInteraction') &&
    item.type === 'commandExecution'
  ) {
    item.output = {
      preview: `${item.output?.preview ?? ''}${delta.text}`,
      truncated: item.output?.truncated ?? false,
      ...(item.output?.artifactRef
        ? { artifactRef: item.output.artifactRef }
        : {}),
    }
    return
  }
  if (delta.type === 'filePatch' && item.type === 'fileChange') {
    item.changes = delta.changes
    return
  }
  if (delta.type === 'toolProgress' && item.type === 'toolCall') {
    item.output ??= { success: true, content: [] }
    item.output.content.push({ type: 'text', text: delta.message })
  }
}

export function findItem(thread: AgentThread, itemId: string) {
  // Newest first: streamed deltas target the running turn's latest items, so this stays
  // cheap per delta however long the thread is.
  const turns = thread.turns?.data ?? []
  for (let t = turns.length - 1; t >= 0; t -= 1) {
    const items = turns[t]!.items
    for (let i = items.length - 1; i >= 0; i -= 1) {
      if (items[i]!.itemId === itemId) return items[i]
    }
  }
  return undefined
}

export function latestTurn(thread: AgentThread) {
  return thread.turns?.data.at(-1)
}

function ensureTurn(thread: AgentThread, turnId: string): AgentTurn {
  thread.turns ??= { data: [] }
  let turn = thread.turns.data.find((candidate) => candidate.turnId === turnId)
  if (!turn) {
    turn = {
      turnId,
      threadId: thread.threadId,
      status: 'accepted',
      itemsView: 'full',
      items: [],
    }
    thread.turns.data.push(turn)
  }
  return turn
}

function upsertTurn(thread: AgentThread, turn: AgentTurn) {
  thread.turns ??= { data: [] }
  const index = thread.turns.data.findIndex(
    (candidate) => candidate.turnId === turn.turnId
  )
  if (index === -1) thread.turns.data.push(turn)
  else {
    const current = thread.turns.data[index]!
    thread.turns.data[index] = {
      ...current,
      ...turn,
      // Runtime turn lifecycle notifications are status snapshots. Item
      // notifications own the accumulated item list and must survive a later
      // terminal turn notification.
      items: current.items,
      itemsView: current.itemsView,
    }
  }
}

function upsertItem(turn: AgentTurn, item: AgentItem) {
  const index = turn.items.findIndex(
    (candidate) => candidate.itemId === item.itemId
  )
  if (index === -1) turn.items.push(item)
  else turn.items[index] = item
}
