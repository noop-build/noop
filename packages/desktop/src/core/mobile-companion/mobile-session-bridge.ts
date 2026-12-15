// Presents each Noop agent thread to the phone as one terminal-backed native-chat tab:
// session.tabs.* lists threads, nativeChat.* streams the transcript, and terminal.send
// decodes the phone's TUI keystrokes back into turn/approval calls.
import { randomUUID } from 'node:crypto'
import { mapLimited, THREAD_READ_CONCURRENCY } from '../../shared/map-limited'
import type {
  AgentApproval,
  AgentItem,
  AgentProtocolEvent,
  AgentThread,
  AgentTurn,
  AgentUserInputRequest,
  SidebarState
} from '@noop-build/agent-runtime-contracts' with { 'resolution-mode': 'import' }
import { isBotAvatarPalette } from '../bots/bot-store'
import { TEAM_QUIET_MARKER, teamMessageBatchCount } from '../../shared/team-message'
import { MobileRpcError, type MobileCompanionServer, type MobileRpcContext } from './mobile-companion-server'
import {
  ACTIVE_TURN_STATUSES,
  threadLifecycle,
  threadToMessages,
  toMs,
  type NativeChatMessage,
  type NativeChatTurnLifecycle
} from './native-chat-mapping'

/** Thread access injected by main.ts (Agent Protocol calls through the desktop's gate). */
export type MobileThreadDeps = {
  chatRequest: (method: string, params: Record<string, unknown>) => Promise<unknown>
  chatModels: (harness: string, accountRef?: string) => object
  listThreadIds: () => Promise<string[]>
  readThread: (threadId: string) => Promise<AgentThread>
  readEvents: (threadId: string) => Promise<{ events: AgentProtocolEvent[]; cursor?: string }>
  /** Streams the thread's events after `cursor`; returns a dispose function. */
  watchThread: (
    threadId: string,
    cursor: string | undefined,
    onEvents: (events: AgentProtocolEvent[]) => void
  ) => () => void
  /** Starts a thread on `driverId`, or on the desktop's default driver when omitted. */
  startThread: (projectId: string, idempotencyKey: string, driverId?: string) => Promise<string>
  /** The desktop's default driver and every driver its runtime can start threads on. */
  drivers: () => { defaultDriverId: string | null; driverIds: string[] }
  startTurn: (threadId: string, text: string, idempotencyKey: string) => Promise<void>
  steerTurn: (threadId: string, turnId: string, text: string, idempotencyKey: string) => Promise<void>
  interruptTurn: (threadId: string, turnId: string, idempotencyKey: string) => Promise<void>
  respondApproval: (
    threadId: string,
    approvalId: string,
    choiceId: string,
    idempotencyKey: string
  ) => Promise<void>
  respondUserInput: (
    threadId: string,
    inputRequestId: string,
    answers: Record<string, string[]>,
    idempotencyKey: string
  ) => Promise<void>
  /** The desktop sidebar's generated thread titles (thread recaps), by thread id. */
  recapTitles?: () => Readonly<Record<string, { title?: string | null }>>
  /** The desktop bot sidebar's inputs: the user's bots (no temporary ones), thread → bot,
   *  the sidebar state, and the threads of team members (never a bot's own chat). */
  botSidebar: () => Promise<{
    bots: MobileBot[]
    threadBots: Record<string, string>
    sidebar: Pick<SidebarState, 'hiddenBotIds' | 'archivedThreadIds' | 'lastViewedAt'>
    memberThreadIds: string[]
  }>
  /** The desktop sidebar's lastViewedAt: thread id → when the user last viewed that chat. */
  lastViewedAt: () => Promise<Record<string, string>>
  /** Stamps one chat's lastViewedAt in the desktop sidebar state, as selecting it there does. */
  markThreadViewed: (threadId: string, stamp: string) => Promise<void>
  /** Starts a new chat with a bot as the desktop's bot sidebar does; returns its thread id. */
  startBotChat: (botId: string, idempotencyKey: string) => Promise<string>
  /** The harnesses a new bot can run on: the agents detected on this computer, as the
   *  desktop's bot editor offers them. */
  botHarnesses: () => Array<{ id: string; label: string }>
  /** Creates the user's bot through the same daemon call as the desktop's bot editor; returns its id. */
  createBot: (input: { name: string; harness: string; avatar: string }) => Promise<{ botId: string; name: string }>
}

export type MobileBot = {
  botId: string
  name: string
  harness: string
  avatar?: string | null
  createdAt: string
}

type RecapTitles = Readonly<Record<string, { title?: string | null }>>

type ThreadState = {
  thread: AgentThread
  approvals: Map<string, AgentApproval>
  userInputs: Map<string, AgentUserInputRequest>
}

type WatchListener = (events: AgentProtocolEvent[] | 'refresh') => void

type Watch = {
  threadId: string
  refs: number
  state: ThreadState
  listeners: Set<WatchListener>
  dispose: () => void
}

type Worktree = { worktreeId: string; projectId: string }

const TERMINAL_PREFIX = 'thread:'
const GROUP_ID = 'noop-threads'
const TAB_RELIST_MS = 3_000
const DEFAULT_CHAT_LIMIT = 40
const MAX_CHAT_LIMIT = 2_000
const ESC = '\x1b'
const MENU_DOWN = `${ESC}[B`
const MAX_MENU_CHOICES = 9
/** Noop driver ids the phone can chat with under the same id (its TuiAgent/AgentType). Others
 *  (omp's terminal-only asks, and agents outside the phone's chat list) report as 'claude'. */
const PHONE_CHAT_AGENTS: ReadonlySet<string> = new Set(['claude', 'codex', 'opencode', 'grok'])

export class MobileSessionBridge {
  readonly #deps: MobileThreadDeps
  readonly #server: Pick<MobileCompanionServer, 'registerMethod' | 'resolveWorktree' | 'worktreeIdsByProject'>
  readonly #publicationEpoch = `noop-desktop:${randomUUID()}`
  readonly #watches = new Map<string, Promise<Watch>>()
  readonly #threadMeta = new Map<string, { projectId: string; title: string }>()
  readonly #tabVersions = new Map<string, { signature: string; version: number }>()
  readonly #activeTab = new Map<string, string>()
  readonly #tabSubscribers = new Map<string, Set<() => Promise<void>>>()
  readonly #chatStreams = new Set<() => void>()
  readonly #subscriptions = new Map<string, () => void>()
  /** The last read of the desktop sidebar's lastViewedAt, for the tabs' unread flags. */
  #lastViewedAt: Record<string, string> = {}
  #nextStreamId = 1

  constructor(options: {
    server: Pick<MobileCompanionServer, 'registerMethod' | 'resolveWorktree' | 'worktreeIdsByProject'>
    deps: MobileThreadDeps
  }) {
    this.#server = options.server
    this.#deps = options.deps
    this.#register()
  }

  /** Re-reads and re-watches every watched thread after the runtime connection restarts. */
  async rearm(): Promise<void> {
    for (const end of [...this.#chatStreams]) end()
    await mapLimited([...this.#watches.values()], THREAD_READ_CONCURRENCY, async (pending) => {
      const watch = await pending
      watch.dispose()
      const { state, cursor } = await this.#hydrate(watch.threadId)
      watch.state = state
      watch.dispose = this.#deps.watchThread(watch.threadId, cursor, (events) =>
        this.#onEvents(watch, events)
      )
      for (const listener of watch.listeners) listener('refresh')
    })
  }

  #register(): void {
    const register = (name: string, handler: (params: Record<string, unknown>, context: MobileRpcContext) => unknown) =>
      this.#server.registerMethod(name, (params, context) =>
        handler(isRecord(params) ? params : {}, context)
      )

    register('worktree.activate', () => ({}))
    register('session.tabs.activate', async (params) => {
      const worktree = await this.#server.resolveWorktree(params.worktree)
      if (worktree && typeof params.tabId === 'string') {
        this.#activeTab.set(worktree.worktreeId, params.tabId)
        await this.#refreshWorktree(worktree.worktreeId)
      }
      return {}
    })
    register('session.tabs.list', async (params) => {
      const worktree = await this.#requireWorktree(params.worktree)
      this.#lastViewedAt = await this.#deps.lastViewedAt()
      const ids = await this.#threadIdsForProject(worktree.projectId)
      const states = await this.#statesFor(ids)
      return this.#tabsResult(worktree.worktreeId, states)
    })
    register('session.tabs.subscribe', (params, context) => this.#subscribeTabs(params, context))
    register('session.tabs.unsubscribe', (params, context) => {
      this.#unsubscribe(context, params.subscriptionId)
      return {}
    })
    register('session.tabs.createTerminal', (params) => this.#createThreadTab(params))
    // The New Tab sheet's agent grid: the drivers Noop can start that the phone can chat with.
    // This host advertises no agent.launch capability and has no agentSession.* methods, so
    // picking one falls through to session.tabs.createTerminal, which starts a Noop thread.
    register('preflight.detectAgents', () => [
      ...new Set(this.#deps.drivers().driverIds.filter((id) => PHONE_CHAT_AGENTS.has(id)))
    ])
    register('settings.get', () => ({
      settings: {
        defaultTuiAgent: phoneAgent(this.#deps.drivers().defaultDriverId),
        disabledTuiAgents: []
      }
    }))
    // The WebView owns one chat. Keep the paired RPC surface limited to its conversation actions.
    register('chat.open', async (params) => {
      const { thread } = await this.#stateFor(requireString(params.threadId, 'threadId'))
      const harness = threadDriverId(thread, this.#deps.drivers().defaultDriverId)
      if (!harness) throw new MobileRpcError('no_driver', 'No agent is configured for this chat.')
      return {
        threadId: thread.threadId,
        projectId: thread.projectId,
        harness,
        accountRef: thread.accountRef ?? null,
        modelRef: thread.modelRef ?? thread.settings?.modelRef ?? null,
        ...this.#deps.chatModels(harness, thread.accountRef)
      }
    })
    register('chat.request', async (params) => {
      const method = requireString(params.method, 'method')
      if (!['thread/read', 'thread/fork', 'thread/resume', 'events/read', 'turn/start', 'turn/steer', 'turn/interrupt',
        'approval/respond', 'user-input/respond', 'thread/goal/set', 'thread/goal/clear'].includes(method)) {
        throw new MobileRpcError('unsupported_method', 'Unsupported chat action.')
      }
      const threadId = requireString(params.threadId, 'threadId')
      const result = await this.#deps.chatRequest(method, {
        ...(isRecord(params.input) ? params.input : {}), threadId
      })
      if (method === 'thread/fork' && isRecord(result) && typeof result.threadId === 'string') {
        const { thread } = await this.#stateFor(threadId)
        const worktreeId = (await this.#server.worktreeIdsByProject()).get(thread.projectId)
        if (worktreeId) await this.#refreshWorktree(worktreeId)
      }
      return result
    })
    register('chat.subscribe', (params, context) => {
      const threadId = requireString(params.threadId, 'threadId')
      const stream = context.stream()
      const cursor = typeof params.cursor === 'string' ? params.cursor : undefined
      const dispose = this.#deps.watchThread(threadId, cursor, (events) => {
        const own = events.filter((event) => event.threadId === threadId)
        if (own.length) stream.emit({ type: 'batch', events: own, cursor: own.at(-1)!.cursor })
      })
      const end = () => {
        this.#unsubscribe(context, context.requestId)
        stream.emit({ type: 'ended' })
      }
      this.#chatStreams.add(end)
      this.#track(context, () => {
        this.#chatStreams.delete(end)
        dispose()
      })
      stream.emit({ type: 'ready' })
    })
    register('chat.unsubscribe', (params, context) => {
      this.#unsubscribe(context, params.subscriptionId)
      return {}
    })

    register('bots.list', () => this.#botsList())
    register('bots.startChat', (params) => this.#startBotChat(params))
    register('bots.create', (params) => this.#createBot(params))
    register('bots.markChatViewed', (params) => this.#markChatViewed(params))

    register('terminal.list', async (params) => {
      const worktree = await this.#requireWorktree(params.worktree)
      const ids = await this.#threadIdsForProject(worktree.projectId)
      const terminals = ids.map((id) => ({
        handle: `${TERMINAL_PREFIX}${id}`,
        worktreeId: worktree.worktreeId,
        title: this.#threadMeta.get(id)?.title ?? 'Thread',
        isActive: this.#activeTab.get(worktree.worktreeId) === id,
        hasRunningProcess: true
      }))
      return { terminals, totalCount: terminals.length, truncated: false }
    })
    // Threads have no PTY: the stream only grants the phone its input lease and stays open.
    register('terminal.subscribe', (_params, context) => {
      context.stream().emit({ type: 'subscribed', streamId: this.#nextStreamId++ })
    })
    register('terminal.unsubscribe', () => ({}))
    register('terminal.read', (params) => ({
      terminal: { handle: params.terminal, draft: '' }
    }))
    register('terminal.send', (params) => this.#terminalSend(params))

    register('nativeChat.subscribe', (params, context) => this.#subscribeChat(params, context))
    register('nativeChat.readSession', async (params) => {
      const threadId = requireString(params.sessionId, 'sessionId')
      const messages = threadToMessages((await this.#stateFor(threadId)).thread)
      const limit = chatLimit(params.limit)
      return { messages: messages.slice(-limit), hasMore: messages.length > limit }
    })
    register('nativeChat.unsubscribe', (params, context) => {
      this.#unsubscribe(context, params.subscriptionId)
      return {}
    })
  }

  async #subscribeTabs(params: Record<string, unknown>, context: MobileRpcContext): Promise<void> {
    const worktree = await this.#requireWorktree(params.worktree)
    const stream = context.stream()
    const watches = new Map<string, Watch>()
    let closed = false
    let lastVersion: number | null = null
    let queue: Promise<void> = Promise.resolve()
    let timer: ReturnType<typeof setInterval> | undefined
    const subscribers = this.#tabSubscribers.get(worktree.worktreeId) ?? new Set()
    this.#tabSubscribers.set(worktree.worktreeId, subscribers)
    const states = () => [...watches.values()].map((watch) => watch.state)
    const publish = () => {
      // Nothing goes out before the snapshot.
      if (closed || lastVersion === null) return
      const body = this.#tabsResult(worktree.worktreeId, states())
      if (body.snapshotVersion === lastVersion) return
      lastVersion = body.snapshotVersion
      stream.emit({ type: 'updated', ...body })
    }
    const listener: WatchListener = () => publish()
    const sync = async () => {
      this.#lastViewedAt = await this.#deps.lastViewedAt()
      for (const id of await this.#threadIdsForProject(worktree.projectId)) {
        if (closed || watches.has(id)) continue
        const watch = await this.#acquire(id)
        if (closed) {
          this.#release(watch)
          continue
        }
        watch.listeners.add(listener)
        watches.set(id, watch)
      }
    }
    const refresh = () => {
      queue = queue.catch(() => undefined).then(sync).then(publish)
      return queue
    }
    this.#track(context, () => {
      closed = true
      clearInterval(timer)
      subscribers.delete(refresh)
      for (const watch of watches.values()) {
        watch.listeners.delete(listener)
        this.#release(watch)
      }
      watches.clear()
    })

    await sync()
    const snapshot = this.#tabsResult(worktree.worktreeId, states())
    lastVersion = snapshot.snapshotVersion
    stream.emit({ type: 'snapshot', ...snapshot })
    // The phone treats the stream as live only once an `updated` frame follows the snapshot.
    stream.emit({ type: 'updated', ...snapshot })
    if (closed) return
    subscribers.add(refresh)
    // Threads created on the desktop appear through a plain re-list.
    timer = setInterval(() => {
      void refresh().catch((error) => console.error('[mobile-companion] tab re-list failed', error))
    }, TAB_RELIST_MS)
  }

  async #subscribeChat(params: Record<string, unknown>, context: MobileRpcContext): Promise<void> {
    const threadId = requireString(params.sessionId, 'sessionId')
    const limit = chatLimit(params.limit)
    const watch = await this.#acquire(threadId)
    const stream = context.stream()
    let lifecycle: NativeChatTurnLifecycle | undefined
    // What the phone holds from this stream: each message's serialized form, in host order,
    // and how many of the newest it was sent.
    let sent = new Map<string, string>()
    let order: string[] = []
    let held = 0
    const remember = (messages: NativeChatMessage[]) => {
      sent = new Map(messages.map((message) => [message.id, JSON.stringify(message)]))
      order = messages.map((message) => message.id)
    }
    const page = (type: 'snapshot' | 'replacement', messages: NativeChatMessage[], size: number) => {
      lifecycle = threadLifecycle(watch.state.thread)
      held = Math.min(size, messages.length)
      remember(messages)
      stream.emit({
        type,
        messages: messages.slice(-size),
        hasMore: messages.length > size,
        ...(lifecycle ? { lifecycle } : {})
      })
    }
    const listener: WatchListener = (events) => {
      const messages = threadToMessages(watch.state.thread)
      if (events === 'refresh') {
        page('snapshot', messages, limit)
        return
      }
      // The phone merges `appended` rows by id and puts unknown ids at the end, so only a
      // pure tail append (or in-place update) may go out that way. A removed, replaced or
      // inserted id (the runtime swapping its provisional user item for the provider's own,
      // a tool result landing behind later rows) restates the phone's window instead.
      if (order.some((id, index) => messages[index]?.id !== id)) {
        page('replacement', messages, Math.min(Math.max(limit, held), MAX_CHAT_LIMIT))
        return
      }
      const changed = messages.filter((message) => sent.get(message.id) !== JSON.stringify(message))
      const next = threadLifecycle(watch.state.thread)
      const lifecycleChanged = JSON.stringify(next) !== JSON.stringify(lifecycle)
      if (changed.length === 0 && !lifecycleChanged) return
      held += messages.length - order.length
      remember(messages)
      lifecycle = next
      stream.emit({ type: 'appended', messages: changed, ...(next ? { lifecycle: next } : {}) })
    }
    page('snapshot', threadToMessages(watch.state.thread), limit)
    watch.listeners.add(listener)
    this.#track(
      context,
      () => {
        watch.listeners.delete(listener)
        this.#release(watch)
      },
      params.subscriptionId
    )
  }

  async #createThreadTab(params: Record<string, unknown>) {
    const worktree = await this.#requireWorktree(params.worktree)
    const key = typeof params.clientMutationId === 'string' ? params.clientMutationId : randomUUID()
    // The phone sends the picked agent; each chat agent is the id of the driver it maps from.
    const driverId =
      typeof params.agent === 'string' && PHONE_CHAT_AGENTS.has(params.agent) ? params.agent : undefined
    const threadId = await this.#deps.startThread(worktree.projectId, key, driverId)
    if (typeof params.agentPrompt === 'string' && params.agentPrompt.trim()) {
      await this.#deps.startTurn(threadId, params.agentPrompt.trim(), `${key}-turn`)
    }
    this.#activeTab.set(worktree.worktreeId, threadId)
    const state = await this.#stateFor(threadId)
    this.#lastViewedAt = await this.#deps.lastViewedAt()
    await this.#refreshWorktree(worktree.worktreeId)
    const ids = await this.#threadIdsForProject(worktree.projectId)
    const states = await this.#statesFor(ids)
    const result = this.#tabsResult(worktree.worktreeId, states)
    return {
      tab: threadTab(state, true, this.#recapTitles(), this.#deps.drivers().defaultDriverId),
      publicationEpoch: result.publicationEpoch,
      snapshotVersion: result.snapshotVersion
    }
  }

  /** One row per visible desktop bot, its chats grouped as the desktop bot sidebar groups them
   *  (unified-chat-ui groupBotSidebar without a query): open, unarchived, not a team member. */
  async #botsList() {
    const [{ bots, threadBots, sidebar, memberThreadIds }, threadIds, worktreeIds] = await Promise.all([
      this.#deps.botSidebar(),
      this.#deps.listThreadIds(),
      this.#server.worktreeIdsByProject()
    ])
    this.#lastViewedAt = sidebar.lastViewedAt
    const hidden = new Set(sidebar.hiddenBotIds)
    const visible = bots.filter((bot) => !hidden.has(bot.botId))
    const visibleIds = new Set(visible.map((bot) => bot.botId))
    const members = new Set(memberThreadIds)
    const chatIds = threadIds.filter((id) => {
      const botId = threadBots[id]
      return botId && visibleIds.has(botId) && !members.has(id) && !sidebar.archivedThreadIds[id]
    })
    const states = (await this.#statesFor(chatIds)).filter(
      (state) => state.thread.status.state !== 'closed'
    )
    const rows = visible.map((bot) => {
      const chats = states
        .filter((state) => threadBots[state.thread.threadId] === bot.botId)
        .sort((left, right) => activityAt(right.thread).localeCompare(activityAt(left.thread)))
      const newest = chats[0]
      // The row previews the newest chat that has a message, so a new empty chat does not make a
      // bot with history read as "No messages yet".
      const shown = chats.find((state) => latestMessagePreview(state.thread) !== '') ?? newest
      const chosen =
        chats.find((state) => pendingApproval(state)) ??
        chats.find((state) => isUnread(state.thread, sidebar.lastViewedAt)) ??
        newest
      const worktreeId = chosen ? worktreeIds.get(chosen.thread.projectId) : undefined
      return {
        botId: bot.botId,
        name: bot.name,
        harness: bot.harness,
        palette: botPalette(bot),
        latestAt: shown ? activityAt(shown.thread) : bot.createdAt,
        preview: shown ? latestMessagePreview(shown.thread) : '',
        needsYou: chosen ? needsYouText(chosen) : null,
        running: chats.some((state) => isTurnActive(state.thread)),
        unread: chats.some((state) => isUnread(state.thread, sidebar.lastViewedAt)),
        chat: chosen && worktreeId ? { worktreeId, tabId: chosen.thread.threadId } : null
      }
    })
    rows.sort((left, right) => right.latestAt.localeCompare(left.latestAt))
    return { bots: rows, harnesses: this.#deps.botHarnesses() }
  }

  /** A new bot from an optional name and a harness; the rest follows the desktop bot editor's defaults
   *  (default model and account, a palette no other bot uses when one is free). A blank name is
   *  passed on empty, and the desktop picks `New bot` / `New bot N`. */
  async #createBot(params: Record<string, unknown>) {
    const name = typeof params.name === 'string' ? params.name.trim() : ''
    const harness = requireString(params.harness, 'harness')
    if (!this.#deps.botHarnesses().some((choice) => choice.id === harness)) {
      throw new MobileRpcError('invalid_params', `${harness} is not available on this computer.`)
    }
    const { bots } = await this.#deps.botSidebar()
    const inUse = new Set(bots.map(botPalette))
    const free = BOT_PALETTE_IDS.filter((id) => !inUse.has(id))
    const pool = free.length ? free : BOT_PALETTE_IDS
    const avatar = pool[Math.floor(Math.random() * pool.length)]!
    // The name comes back because the desktop names a bot created without one.
    return await this.#deps.createBot({ name, harness, avatar })
  }

  /** The phone showed this chat: stamp it viewed as the desktop bot sidebar does when a chat is
   *  selected (BotSidebar's lastViewedAt effect), then republish the chat's tabs. */
  async #markChatViewed(params: Record<string, unknown>) {
    const threadId = requireString(params.threadId, 'threadId')
    const { thread } = await this.#stateFor(threadId)
    const activity = activityAt(thread)
    const now = new Date().toISOString()
    const stamp = activity > now ? activity : now
    const current = (await this.#deps.lastViewedAt())[threadId]
    if (!current || Date.parse(current) < Date.parse(stamp) - 1000) {
      await this.#deps.markThreadViewed(threadId, stamp)
    }
    const worktreeId = (await this.#server.worktreeIdsByProject()).get(thread.projectId)
    if (worktreeId) await this.#refreshWorktree(worktreeId)
    return {}
  }

  async #startBotChat(params: Record<string, unknown>) {
    const botId = requireString(params.botId, 'botId')
    const key = typeof params.clientMutationId === 'string' ? params.clientMutationId : randomUUID()
    const threadId = await this.#deps.startBotChat(botId, key)
    const { thread } = await this.#stateFor(threadId)
    const worktreeId = (await this.#server.worktreeIdsByProject()).get(thread.projectId)
    if (!worktreeId) {
      throw new MobileRpcError('worktree_not_found', `No worktree lists project ${thread.projectId}`)
    }
    this.#activeTab.set(worktreeId, threadId)
    await this.#refreshWorktree(worktreeId)
    return { worktreeId, tabId: threadId }
  }

  async #terminalSend(params: Record<string, unknown>) {
    const terminal = requireString(params.terminal, 'terminal')
    if (!terminal.startsWith(TERMINAL_PREFIX)) {
      throw new MobileRpcError('terminal_not_found', `Unknown terminal: ${terminal}`)
    }
    const threadId = terminal.slice(TERMINAL_PREFIX.length)
    const text = typeof params.text === 'string' ? params.text : ''
    const accepted = {
      send: { handle: terminal, accepted: true, bytesWritten: text.length, writeSettlement: { outcome: 'accepted' } }
    }
    const refused = {
      send: { handle: terminal, accepted: false, bytesWritten: 0, writeSettlement: { outcome: 'refused' } }
    }
    const key = randomUUID()

    if (typeof params.requireStartupDialog === 'string') {
      return (await this.#answerMenu(threadId, params.requireStartupDialog, text, key)) ? accepted : refused
    }
    // Ctrl+U / Ctrl+K bursts clear the TUI input line; a thread has none.
    if (/^[\x15\x0b]+$/.test(text)) return accepted
    const thread = (await this.#stateFor(threadId)).thread
    const activeTurn = latestActiveTurn(thread)
    if (text === ESC) {
      // One key per turn: OpenCode's Stop sends a second Escape, which must not interrupt twice.
      if (activeTurn) {
        await this.#deps.interruptTurn(threadId, activeTurn.turnId, `interrupt-${activeTurn.turnId}`)
      }
      return accepted
    }
    if (params.enter === true) {
      const body = text
        .split(`${ESC}[200~`)
        .join('')
        .split(`${ESC}[201~`)
        .join('')
        .replace(/\r/g, '\n')
        .trim()
      if (!body) return accepted
      if (activeTurn) {
        // A driver without steering cannot take input mid-turn, and the thread has no queue.
        if (!thread.capabilities.canSteer) return refused
        await this.#deps.steerTurn(threadId, activeTurn.turnId, body, key)
      } else await this.#deps.startTurn(threadId, body, key)
      return accepted
    }
    // Other keystrokes (selector key groups, image pastes) have no thread equivalent.
    return refused
  }

  /** Answers the approval or question card whose envelope the phone echoes back. */
  async #answerMenu(threadId: string, envelopeText: string, text: string, key: string): Promise<boolean> {
    const envelope = parseJson(envelopeText)
    const marker = isRecord(envelope) && isRecord(envelope.noop) ? envelope.noop : null
    const menu = isRecord(envelope) && isRecord(envelope.startupMenu) ? envelope.startupMenu : null
    const sends = Array.isArray(menu?.choices)
      ? menu.choices.map((choice: unknown) => (isRecord(choice) ? choice.send : undefined))
      : []
    const index = sends.indexOf(text)
    const state = await this.#stateFor(threadId)

    if (typeof marker?.approvalId === 'string') {
      const approval = state.approvals.get(marker.approvalId)
      if (approval?.status !== 'pending') return false
      const choice =
        index >= 0
          ? approval.choices[index]
          : text === ESC
            ? approval.choices.find((candidate) => candidate.decision !== 'allow')
            : undefined
      if (!choice) return false
      await this.#deps.respondApproval(threadId, approval.approvalId, choice.choiceId, key)
      return true
    }
    if (typeof marker?.inputRequestId === 'string' && typeof marker.questionId === 'string') {
      const request = state.userInputs.get(marker.inputRequestId)
      const question = request?.questions.find((entry) => entry.questionId === marker.questionId)
      const option = index >= 0 ? question?.options?.[index] : undefined
      if (request?.status !== 'pending' || !question || !option) return false
      await this.#deps.respondUserInput(
        threadId,
        request.inputRequestId,
        { [question.questionId]: [option.optionId] },
        key
      )
      return true
    }
    return false
  }

  #tabsResult(worktreeId: string, states: ThreadState[]) {
    const sorted = [...states].sort((left, right) =>
      right.thread.recencyAt.localeCompare(left.thread.recencyAt)
    )
    const ids = sorted.map((state) => state.thread.threadId)
    const chosen = this.#activeTab.get(worktreeId)
    const active = chosen && ids.includes(chosen) ? chosen : (ids[0] ?? null)
    const recaps = this.#recapTitles()
    const { defaultDriverId } = this.#deps.drivers()
    const body = {
      worktree: worktreeId,
      publicationEpoch: this.#publicationEpoch,
      activeGroupId: active ? GROUP_ID : null,
      activeTabId: active,
      activeTabType: active ? ('terminal' as const) : null,
      tabGroups: active
        ? [{ id: GROUP_ID, activeTabId: active, tabOrder: ids, recentTabIds: [active] }]
        : [],
      tabs: sorted.map((state) => ({
        ...threadTab(state, state.thread.threadId === active, recaps, defaultDriverId),
        // Only set when true, so a tab that was never unread is published as before.
        ...(isUnread(state.thread, this.#lastViewedAt) ? { unread: true } : {})
      }))
    }
    const signature = JSON.stringify(body)
    const previous = this.#tabVersions.get(worktreeId)
    const current =
      previous?.signature === signature
        ? previous
        : { signature, version: (previous?.version ?? 0) + 1 }
    this.#tabVersions.set(worktreeId, current)
    return { ...body, snapshotVersion: current.version }
  }

  async #refreshWorktree(worktreeId: string): Promise<void> {
    await Promise.all([...(this.#tabSubscribers.get(worktreeId) ?? [])].map((refresh) => refresh()))
  }

  async #threadIdsForProject(projectId: string): Promise<string[]> {
    const ids = await this.#deps.listThreadIds()
    await mapLimited(
      ids.filter((id) => !this.#threadMeta.has(id)),
      THREAD_READ_CONCURRENCY,
      async (id) => this.#noteThread(await this.#deps.readThread(id))
    )
    return ids.filter((id) => this.#threadMeta.get(id)?.projectId === projectId)
  }

  #statesFor(threadIds: string[]): Promise<ThreadState[]> {
    return mapLimited(threadIds, THREAD_READ_CONCURRENCY, (id) => this.#stateFor(id))
  }

  async #stateFor(threadId: string): Promise<ThreadState> {
    const watch = this.#watches.get(threadId)
    return watch ? (await watch).state : (await this.#hydrate(threadId)).state
  }

  async #hydrate(threadId: string): Promise<{ state: ThreadState; cursor?: string }> {
    const [thread, events] = await Promise.all([
      this.#deps.readThread(threadId),
      this.#deps.readEvents(threadId)
    ])
    const state: ThreadState = { thread, approvals: new Map(), userInputs: new Map() }
    for (const event of events.events) {
      if (event.threadId === threadId) applyEvent(state, event)
    }
    this.#noteThread(state.thread)
    return { state, cursor: events.cursor }
  }

  async #acquire(threadId: string): Promise<Watch> {
    let pending = this.#watches.get(threadId)
    if (!pending) {
      pending = this.#openWatch(threadId)
      this.#watches.set(threadId, pending)
      const opened = pending
      opened.catch(() => {
        if (this.#watches.get(threadId) === opened) this.#watches.delete(threadId)
      })
    }
    const watch = await pending
    // Released to zero (and closed) while this caller waited: open a fresh one.
    if (this.#watches.get(threadId) !== pending) return this.#acquire(threadId)
    watch.refs += 1
    return watch
  }

  async #openWatch(threadId: string): Promise<Watch> {
    const { state, cursor } = await this.#hydrate(threadId)
    const watch: Watch = { threadId, refs: 0, state, listeners: new Set(), dispose: () => undefined }
    watch.dispose = this.#deps.watchThread(threadId, cursor, (events) => this.#onEvents(watch, events))
    return watch
  }

  #release(watch: Watch): void {
    watch.refs -= 1
    if (watch.refs > 0) return
    watch.dispose()
    this.#watches.delete(watch.threadId)
  }

  #onEvents(watch: Watch, events: AgentProtocolEvent[]): void {
    const own = events.filter((event) => event.threadId === watch.threadId)
    if (own.length === 0) return
    for (const event of own) applyEvent(watch.state, event)
    this.#noteThread(watch.state.thread)
    for (const listener of watch.listeners) listener(own)
  }

  #noteThread(thread: AgentThread): void {
    this.#threadMeta.set(thread.threadId, {
      projectId: thread.projectId,
      title: threadTitle(thread, this.#recapTitles())
    })
  }

  #recapTitles(): RecapTitles {
    return this.#deps.recapTitles?.() ?? {}
  }

  async #requireWorktree(selector: unknown): Promise<Worktree> {
    const worktree = await this.#server.resolveWorktree(selector)
    if (!worktree) throw new MobileRpcError('worktree_not_found', `Unknown worktree: ${String(selector)}`)
    return worktree
  }

  /** Runs `cleanup` once, on socket close or on the matching unsubscribe. */
  #track(context: MobileRpcContext, cleanup: () => void, subscriptionId: unknown = context.requestId): void {
    const key = typeof subscriptionId === 'string' ? `${context.deviceId}\0${subscriptionId}` : null
    let done = false
    const once = () => {
      if (done) return
      done = true
      if (key && this.#subscriptions.get(key) === once) this.#subscriptions.delete(key)
      cleanup()
    }
    if (key) this.#subscriptions.set(key, once)
    context.onClose(once)
  }

  #unsubscribe(context: MobileRpcContext, subscriptionId: unknown): void {
    if (typeof subscriptionId !== 'string') return
    this.#subscriptions.get(`${context.deviceId}\0${subscriptionId}`)?.()
  }
}

/** Mirrors the renderer's fold (useUnifiedAgentChat applyResourceEventToThread / applyEvents). */
function applyEvent(state: ThreadState, envelope: AgentProtocolEvent): void {
  const event = envelope.event
  const turns = state.thread.turns?.data ?? []
  switch (event.type) {
    case 'thread.changed':
      state.thread = { ...event.thread, turns: event.thread.turns ?? state.thread.turns }
      return
    case 'turn.changed': {
      const previous = turns.find((turn) => turn.turnId === event.turn.turnId)
      // A turn snapshot without items must not erase the items already folded in.
      const turn =
        previous && event.turn.items.length === 0 ? { ...event.turn, items: previous.items } : event.turn
      state.thread = {
        ...state.thread,
        turns: {
          data: previous
            ? turns.map((entry) => (entry === previous ? turn : entry))
            : [...turns, turn]
        }
      }
      return
    }
    case 'item.changed': {
      const item = event.item
      state.thread = {
        ...state.thread,
        turns: {
          data: turns.map((turn) =>
            turn.turnId !== item.turnId
              ? turn
              : {
                  ...turn,
                  items: turn.items.some((entry) => entry.itemId === item.itemId)
                    ? turn.items.map((entry) => (entry.itemId === item.itemId ? item : entry))
                    : [...turn.items, item]
                }
          )
        }
      }
      return
    }
    case 'approval.changed':
      state.approvals.set(event.approval.approvalId, event.approval)
      return
    case 'userInput.changed':
      state.userInputs.set(event.request.inputRequestId, event.request)
      return
  }
}

function threadTab(
  threadState: ThreadState,
  isActive: boolean,
  recaps: RecapTitles,
  defaultDriverId: string | null
) {
  const { thread } = threadState
  const turns = thread.turns?.data ?? []
  // Status follows the latest turn only, the same turn the transcript lifecycle reports, so
  // the tab and the chat composer cannot disagree, and the reply preview never shows an
  // earlier turn's text while a new one runs.
  const lastTurn = turns.at(-1)
  const activeTurn = lastTurn && ACTIVE_TURN_STATUSES.includes(lastTurn.status) ? lastTurn : undefined
  const approval = [...threadState.approvals.values()].find((entry) => entry.status === 'pending')
  const input = [...threadState.userInputs.values()].find((entry) => entry.status === 'pending')
  const lastAssistant = lastOf(
    lastTurn?.items ?? [],
    (item) => item.type === 'agentMessage' && item.text.trim() !== ''
  )
  const lastUser = lastOf(lastTurn?.items ?? [], (item) => item.type === 'userMessage')
  const blockedSince = approval?.requestedAt ?? input?.requestedAt
  const state = blockedSince ? 'blocked' : activeTurn ? 'working' : 'done'
  const updatedAt = toMs(thread.updatedAt) ?? 0
  const stateStartedAt =
    (state === 'blocked'
      ? toMs(blockedSince)
      : state === 'working'
        ? toMs(activeTurn?.startedAt)
        : toMs(lastTurn?.completedAt)) ?? updatedAt
  const leafId = threadLeafId(thread.threadId)
  const terminal = `${TERMINAL_PREFIX}${thread.threadId}`
  const interactivePrompt = approval
    ? approvalPrompt(approval)
    : input
      ? userInputPrompt(input)
      : undefined
  return {
    type: 'terminal' as const,
    id: thread.threadId,
    title: threadTitle(thread, recaps),
    parentTabId: thread.threadId,
    leafId,
    status: 'ready' as const,
    terminal,
    viewMode: 'chat' as const,
    isActive,
    agentStatus: {
      state,
      prompt: lastUser?.type === 'userMessage' ? userText(lastUser) : '',
      updatedAt: Math.max(updatedAt, stateStartedAt),
      stateStartedAt,
      agentType: phoneAgent(threadDriverId(thread, defaultDriverId)),
      paneKey: `${thread.threadId}:${leafId}`,
      terminalHandle: terminal,
      stateHistory: [],
      // The host owns this session's truth, so the status never ages into "unknown".
      structuredHostOwned: true as const,
      providerSession: { key: 'session_id' as const, id: thread.threadId },
      ...(interactivePrompt ? { interactivePrompt } : {}),
      ...(lastAssistant?.type === 'agentMessage'
        ? { lastAssistantMessage: lastAssistant.text.slice(0, 2_000) }
        : {}),
      ...(state === 'done' && (lastTurn?.status === 'interrupted' || lastTurn?.status === 'cancelled')
        ? { interrupted: true }
        : {})
    }
  }
}

function approvalSubject(approval: AgentApproval): string {
  const action = approval.action
  return action.type === 'command'
    ? `Run command:\n${action.command}`
    : action.type === 'fileChange'
      ? `Change files:\n${action.changes.map((change) => change.path.displayPath ?? change.path.relativePath).join('\n')}`
      : action.type === 'networkAccess'
        ? `Network access: ${action.host}`
        : action.type === 'toolCall'
          ? `Use tool: ${action.tool.displayName ?? action.tool.name}`
          : `Permissions: ${action.requestedCapabilities.join(', ')}`
}

function approvalPrompt(approval: AgentApproval): string {
  const subject = approvalSubject(approval)
  return JSON.stringify({
    startupMenu: {
      description: [subject, approval.reason].filter(Boolean).join('\n\n').slice(0, 4_000),
      choices: approval.choices.slice(0, MAX_MENU_CHOICES).map((choice, index) => ({
        label: (choice.label || choice.decision).slice(0, 300),
        send: `${MENU_DOWN.repeat(index)}\r`
      }))
    },
    noop: { approvalId: approval.approvalId }
  })
}

// Single-question, single-choice requests become a menu card; anything richer is shown as a
// card without choices, which the phone presents as "answer it on the host".
function userInputPrompt(request: AgentUserInputRequest): string {
  const question = request.questions.length === 1 ? request.questions[0] : undefined
  const options = question?.options ?? []
  const answerable = question && options.length > 0 && options.length <= MAX_MENU_CHOICES
  const description = request.questions
    .map((entry) => [entry.header, entry.prompt].filter(Boolean).join(': '))
    .join('\n')
  return JSON.stringify({
    startupMenu: {
      description: (answerable ? description : `Answer on the desktop:\n${description}`).slice(0, 4_000),
      choices: answerable
        ? options.map((option, index) => ({
            label: (option.label || option.optionId).slice(0, 300),
            send: `${MENU_DOWN.repeat(index)}\r`
          }))
        : []
    },
    noop: {
      inputRequestId: request.inputRequestId,
      ...(answerable ? { questionId: question.questionId } : {})
    }
  })
}

function pendingApproval(state: ThreadState): AgentApproval | undefined {
  return [...state.approvals.values()].find((entry) => entry.status === 'pending')
}

/** What a chat waits on the user for, as one line: its pending approval, else its pending question. */
function needsYouText(state: ThreadState): string | null {
  const approval = pendingApproval(state)
  const input = [...state.userInputs.values()].find((entry) => entry.status === 'pending')
  const question = input?.questions[0]
  const text = approval ? approvalSubject(approval) : question ? question.prompt || question.header : null
  return text === null ? null : text.replace(/\s+/g, ' ').trim().slice(0, 200)
}

function isTurnActive(thread: AgentThread): boolean {
  const lastTurn = thread.turns?.data.at(-1)
  return Boolean(lastTurn && ACTIVE_TURN_STATUSES.includes(lastTurn.status))
}

// The rest mirrors @noop-build/unified-chat-ui (bot-sidebar-model, bot-avatar), which main's
// CommonJS build cannot import (it ships TypeScript source).

function activityAt(thread: AgentThread): string {
  return thread.recencyAt || thread.updatedAt || ''
}

/** isThreadUnread: moved after the user last viewed it; never viewed counts as read. */
function isUnread(thread: AgentThread, lastViewedAt: Record<string, string>): boolean {
  const viewed = lastViewedAt[thread.threadId]
  if (viewed === undefined) return false
  const activity = Date.parse(activityAt(thread))
  return Number.isFinite(activity) && activity > (Date.parse(viewed) || 0)
}

const BOT_PALETTE_IDS = [
  'coral', 'tangerine', 'honey', 'lime', 'mint', 'teal', 'sky', 'indigo', 'violet', 'orchid', 'rose', 'graphite'
] as const

/** resolveBotAvatar: the stored palette, else one derived from the id (FNV-1a); `noop` is coral. */
function botPalette(bot: MobileBot): string {
  if (isBotAvatarPalette(bot.avatar)) return bot.avatar
  if (bot.botId === 'noop') return 'coral'
  let hash = 0x811c9dc5
  for (let index = 0; index < bot.botId.length; index++) {
    hash ^= bot.botId.charCodeAt(index)
    hash = Math.imul(hash, 0x01000193)
  }
  return BOT_PALETTE_IDS[(hash >>> 0) % BOT_PALETTE_IDS.length]!
}

/** latestMessagePreview: the newest user or assistant text as one plain line. Session
 *  instructions, team-message batches and quiet team replies are skipped. */
function latestMessagePreview(thread: AgentThread): string {
  const turns = thread.turns?.data ?? []
  for (let t = turns.length - 1; t >= 0; t--) {
    const items = turns[t]!.items
    for (let i = items.length - 1; i >= 0; i--) {
      const item = items[i]!
      const text =
        item.type === 'agentMessage'
          ? item.text.trim() === TEAM_QUIET_MARKER
            ? ''
            : item.text
          : item.type === 'userMessage'
            ? userText(item)
            : ''
      if (text.trimStart().startsWith('<noop-session-instructions>') || teamMessageBatchCount(text) !== null) continue
      if (text.trim()) return plainTextPreview(text)
    }
  }
  return ''
}

function plainTextPreview(markdown: string): string {
  return markdown
    .replace(/```[^\n]*\n?/g, ' ')
    .replace(/!\[([^\]]*)\]\([^)]*\)/g, '$1')
    .replace(/\[([^\]]*)\]\([^)]*\)/g, '$1')
    .replace(/^\s{0,3}(#{1,6}\s+|>\s?|[-*+]\s+|\d+\.\s+)/gm, '')
    .replace(/(\*\*|__|~~|`)/g, '')
    .replace(/(^|\s)[*_](\S[^*_]*\S|\S)[*_](?=\s|$|[.,!?;:])/g, '$1$2')
    .replace(/\s+/g, ' ')
    .trim()
    .slice(0, 200)
}

/** The driver running a thread, read from its accountRef as the app-server's thread/start
 *  resolves it (accountExecutionProfile); no accountRef means the project's default driver. */
function threadDriverId(thread: AgentThread, defaultDriverId: string | null): string | null {
  const ref = thread.accountRef
  if (!ref) return defaultDriverId
  if (ref.startsWith('claude:')) return 'claude'
  if (ref.startsWith('copilot:')) return 'copilot'
  if (ref === 'opencode:copilot') return 'opencode'
  if (ref.startsWith('pi:')) return 'pi'
  if (ref.startsWith('hermes:')) return 'hermes'
  if (ref.startsWith('agent:')) return ref.slice('agent:'.length)
  return 'codex'
}

function phoneAgent(driverId: string | null): string {
  return driverId && PHONE_CHAT_AGENTS.has(driverId) ? driverId : 'claude'
}

function latestActiveTurn(thread: AgentThread): AgentTurn | undefined {
  return lastOf(thread.turns?.data ?? [], (turn) => ACTIVE_TURN_STATUSES.includes(turn.status))
}

/** The desktop sidebar's title (thread title, then its recap title), else the first prompt. */
function threadTitle(thread: AgentThread, recaps: RecapTitles): string {
  const firstPrompt = thread.turns?.data[0]?.items.find((item) => item.type === 'userMessage')
  const title =
    thread.title?.trim() ||
    recaps[thread.threadId]?.title?.trim() ||
    (firstPrompt?.type === 'userMessage' ? userText(firstPrompt).trim() : '') ||
    'New thread'
  return title.slice(0, 80)
}

function userText(item: Extract<AgentItem, { type: 'userMessage' }>): string {
  return item.content.flatMap((part) => (part.type === 'text' ? [part.text] : [])).join('\n')
}

/** The phone's pane-key parser requires the leaf id to be a UUID; thread ids embed one. */
function threadLeafId(threadId: string): string {
  const match = /[0-9a-f]{8}-[0-9a-f]{4}-[1-5][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}/.exec(threadId)
  if (match) return match[0]
  const hex = Buffer.from(threadId).toString('hex').padEnd(32, '0').slice(0, 32)
  return `${hex.slice(0, 8)}-${hex.slice(8, 12)}-4${hex.slice(13, 16)}-8${hex.slice(17, 20)}-${hex.slice(20, 32)}`
}

function lastOf<T>(values: readonly T[], predicate: (value: T) => boolean): T | undefined {
  for (let index = values.length - 1; index >= 0; index -= 1) {
    if (predicate(values[index]!)) return values[index]
  }
  return undefined
}

function chatLimit(value: unknown): number {
  return typeof value === 'number' && Number.isInteger(value) && value > 0
    ? Math.min(value, MAX_CHAT_LIMIT)
    : DEFAULT_CHAT_LIMIT
}

function requireString(value: unknown, name: string): string {
  if (typeof value !== 'string' || !value) throw new MobileRpcError('invalid_params', `Missing ${name}`)
  return value
}

function parseJson(text: string): unknown {
  try {
    return JSON.parse(text)
  } catch {
    return undefined
  }
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}
