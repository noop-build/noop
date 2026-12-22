import { getAgentHarnessCatalogEntry, isAgentHarnessId, type AgentHarnessId } from './catalog'
import type {
  AgentApproval,
  AgentThread,
  AgentUserInput,
} from './types'
import type { UnifiedOrchestrationWorkerSummary } from './workspace-types'

export type WorkspaceAttentionSessionState = 'waiting' | 'working'

export type WorkspaceAttentionReason =
  | 'Asked a question'
  | 'Waiting for approval'
  | 'Needs attention'
  | 'Working…'

export type WorkspaceAttentionSession = {
  threadId: string
  projectId: string
  title: string
  agentId: AgentHarnessId
  agentShortName: string
  state: WorkspaceAttentionSessionState
  reason: WorkspaceAttentionReason
  priority: number
  recencyAt: string
}

export type WorkspaceAttentionSummary = {
  waitingSessions: WorkspaceAttentionSession[]
  workingSessions: WorkspaceAttentionSession[]
  moreWaitingLabel: string | null
  moreWorkingLabel: string | null
  uncommittedFileCount: number
  hasContent: boolean
}

const AGENT_SHORT_NAMES: Partial<Record<AgentHarnessId, string>> = {
  claude: 'Claude',
  openclaude: 'Claude',
  codex: 'Codex',
  opencode: 'OpenCode',
  pi: 'Pi',
  hermes: 'Hermes',
  gemini: 'Gemini',
  cursor: 'Cursor',
  aider: 'Aider',
  goose: 'Goose',
  amp: 'Amp',
  droid: 'Droid',
  copilot: 'Copilot',
  grok: 'Grok',
}

export function getAgentShortDisplayName(agentId: AgentHarnessId): string {
  return (
    AGENT_SHORT_NAMES[agentId] ??
    getAgentHarnessCatalogEntry(agentId)?.name ??
    agentId
  )
}

export function inferThreadAgentId(
  thread: AgentThread,
  fallbackAgentId: AgentHarnessId = 'codex',
  workerAgentId?: AgentHarnessId
): AgentHarnessId {
  if (workerAgentId) return workerAgentId
  const ref = thread.accountRef
  if (!ref) return fallbackAgentId
  if (ref.startsWith('claude:')) return 'claude'
  if (ref.startsWith('copilot:')) return 'copilot'
  if (ref === 'opencode:copilot' || ref === 'agent:opencode') return 'opencode'
  if (ref.startsWith('agent:')) {
    const candidate = ref.slice('agent:'.length)
    if (isAgentHarnessId(candidate)) return candidate
  }
  if (ref.startsWith('acct-') || ref.startsWith('codex')) return 'codex'
  return fallbackAgentId
}

function extractMeaningfulLine(rawText: string): string | null {
  const lines = rawText
    .split(/\r?\n/)
    .map((line) => line.trim())
    .filter(Boolean)

  for (const line of lines) {
    const labeled = line.match(
      /(?:Objective|Task(?:\s+Title)?|Spec|Subject|Goal):\s*(.+)$/i
    )
    if (labeled?.[1]?.trim()) {
      return truncateTitle(labeled[1].trim())
    }
  }

  for (const line of lines) {
    if (
      line.startsWith('[Noop Multi-Agent Dispatch]') ||
      line.startsWith('[Decision Gate') ||
      line.startsWith('Run ID:') ||
      line.startsWith('Task ID:') ||
      line.startsWith('Dispatch ID:') ||
      line.startsWith('Worker Role:') ||
      line.startsWith('Context handed off from previous agent session')
    ) {
      continue
    }
    return truncateTitle(line)
  }

  return null
}

export function cleanAttentionSessionTitle(thread: AgentThread): string {
  const explicit = thread.title?.trim()
  if (explicit) return truncateTitle(explicit)

  const fromPreview = thread.preview ? extractMeaningfulLine(thread.preview) : null
  if (fromPreview) return fromPreview

  const firstUserTurn = thread.turns?.data[0]
  if (firstUserTurn) {
    const userItem = firstUserTurn.items.find((i) => i.type === 'userMessage')
    if (userItem && userItem.type === 'userMessage') {
      const text = userItem.content
        .filter((part): part is Extract<typeof part, { type: 'text' }> => part.type === 'text')
        .map((part) => part.text)
        .join('\n')
        .trim()
      const fromTurn = text ? extractMeaningfulLine(text) : null
      if (fromTurn) return fromTurn
    }
  }

  return 'New thread'
}

function truncateTitle(text: string, maxChars = 48): string {
  const collapsed = text.replace(/\s+/g, ' ').trim()
  if (collapsed.length <= maxChars) return collapsed
  return `${collapsed.slice(0, maxChars - 1).trimEnd()}…`
}

function lastTurnAskedQuestionInText(thread: AgentThread): boolean {
  const lastTurn = thread.turns?.data.at(-1)
  if (!lastTurn || lastTurn.status !== 'completed') return false

  for (let i = lastTurn.items.length - 1; i >= 0; i -= 1) {
    const item = lastTurn.items[i]!
    if (item.type === 'agentMessage') {
      const trimmed = item.text.trim()
      if (!trimmed) continue
      // Strip trailing markdown formatting like `**` or `)` if wrapping a question mark
      const stripped = trimmed.replace(/[*_`)\]"'”’]+$/g, '').trimEnd()
      return stripped.endsWith('?') || stripped.endsWith('？')
    }
  }
  return false
}

function lastTurnHasPendingQuestionItem(thread: AgentThread): boolean {
  const lastTurn = thread.turns?.data.at(-1)
  if (!lastTurn) return false
  return lastTurn.items.some((item) => {
    if (item.status !== 'inProgress') return false
    if (item.type === 'toolCall') {
      return /ask.*question|request_user_input|user_input/i.test(item.tool.name)
    }
    return false
  })
}

function formatMoreSessionsLabel(
  sessions: readonly WorkspaceAttentionSession[],
  verb: 'waiting' | 'working'
): string | null {
  if (sessions.length === 0) return null
  const count = sessions.length
  const noun = count === 1 ? 'session' : 'sessions'
  const uniqueNames = Array.from(
    new Set(sessions.map((s) => s.agentShortName))
  )
  if (uniqueNames.length === 1) {
    return `${uniqueNames[0]} is ${verb} in ${count} more ${noun}`
  }
  return `Agents are ${verb} in ${count} more ${noun}`
}

export function deriveWorkspaceAttentionSummary(input: {
  threads: readonly AgentThread[]
  currentThreadId?: string | null
  workers?: readonly UnifiedOrchestrationWorkerSummary[]
  approvals?: readonly AgentApproval[]
  userInputs?: readonly AgentUserInput[]
  uncommittedFileCount?: number
  defaultAgentId?: AgentHarnessId
  resolveThreadAgent?: (thread: AgentThread) => AgentHarnessId
}): WorkspaceAttentionSummary {
  const {
    threads,
    currentThreadId = null,
    workers = [],
    approvals = [],
    userInputs = [],
    uncommittedFileCount = 0,
    defaultAgentId = 'codex',
    resolveThreadAgent,
  } = input

  const workerByThread = new Map<string, UnifiedOrchestrationWorkerSummary>()
  for (const worker of workers) {
    if (worker.threadId) {
      workerByThread.set(worker.threadId, worker)
    }
  }

  const pendingUserInputThreadIds = new Set(
    userInputs
      .filter((u) => u.status === 'pending')
      .map((u) => u.threadId)
  )

  const pendingApprovalThreadIds = new Set(
    approvals
      .filter((a) => a.status === 'pending')
      .map((a) => a.threadId)
  )

  const waitingSessions: WorkspaceAttentionSession[] = []
  const workingSessions: WorkspaceAttentionSession[] = []

  for (const thread of threads) {
    if (thread.status.state === 'closed') continue
    const turnCount = thread.turns?.data.length ?? 0
    if (thread.threadId === currentThreadId && turnCount === 0) {
      continue
    }

    const worker = workerByThread.get(thread.threadId)
    if (worker && (worker.status === 'stopped' || worker.status === 'failed')) {
      continue
    }

    const agentId = resolveThreadAgent
      ? resolveThreadAgent(thread)
      : inferThreadAgentId(thread, defaultAgentId, worker?.agentId)
    const agentShortName = getAgentShortDisplayName(agentId)
    const title = cleanAttentionSessionTitle(thread)

    const hasUserInputBlocker =
      thread.status.blockers.includes('userInput') ||
      pendingUserInputThreadIds.has(thread.threadId) ||
      lastTurnHasPendingQuestionItem(thread)

    const hasGateBlocker = worker?.status === 'waiting'

    const hasApprovalBlocker =
      thread.status.blockers.includes('approval') ||
      pendingApprovalThreadIds.has(thread.threadId)

    if (hasUserInputBlocker) {
      waitingSessions.push({
        threadId: thread.threadId,
        projectId: thread.projectId,
        title,
        agentId,
        agentShortName,
        state: 'waiting',
        reason: 'Asked a question',
        priority: 100,
        recencyAt: thread.recencyAt,
      })
      continue
    }

    if (hasGateBlocker) {
      waitingSessions.push({
        threadId: thread.threadId,
        projectId: thread.projectId,
        title,
        agentId,
        agentShortName,
        state: 'waiting',
        reason: 'Asked a question',
        priority: 95,
        recencyAt: thread.recencyAt,
      })
      continue
    }

    if (hasApprovalBlocker) {
      waitingSessions.push({
        threadId: thread.threadId,
        projectId: thread.projectId,
        title,
        agentId,
        agentShortName,
        state: 'waiting',
        reason: 'Waiting for approval',
        priority: 90,
        recencyAt: thread.recencyAt,
      })
      continue
    }

    const isActivelyWorking =
      thread.status.state === 'active' ||
      worker?.status === 'working' ||
      worker?.status === 'starting'

    if (isActivelyWorking) {
      workingSessions.push({
        threadId: thread.threadId,
        projectId: thread.projectId,
        title,
        agentId,
        agentShortName,
        state: 'working',
        reason: 'Working…',
        priority: 50,
        recencyAt: thread.recencyAt,
      })
      continue
    }

    if (lastTurnAskedQuestionInText(thread)) {
      waitingSessions.push({
        threadId: thread.threadId,
        projectId: thread.projectId,
        title,
        agentId,
        agentShortName,
        state: 'waiting',
        reason: 'Asked a question',
        priority: 75,
        recencyAt: thread.recencyAt,
      })
    }
  }

  const sortByPriorityAndRecency = (
    a: WorkspaceAttentionSession,
    b: WorkspaceAttentionSession
  ) => {
    if (b.priority !== a.priority) return b.priority - a.priority
    return b.recencyAt.localeCompare(a.recencyAt)
  }

  waitingSessions.sort(sortByPriorityAndRecency)
  workingSessions.sort(sortByPriorityAndRecency)

  const normalizedUncommitted = Math.max(0, Math.floor(uncommittedFileCount))
  const moreWaiting = waitingSessions.slice(1)
  const moreWorking = workingSessions.slice(1)

  return {
    waitingSessions,
    workingSessions,
    moreWaitingLabel: formatMoreSessionsLabel(moreWaiting, 'waiting'),
    moreWorkingLabel: formatMoreSessionsLabel(moreWorking, 'working'),
    uncommittedFileCount: normalizedUncommitted,
    hasContent:
      waitingSessions.length > 0 ||
      workingSessions.length > 0 ||
      normalizedUncommitted > 0,
  }
}
