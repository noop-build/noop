import { skillTokens } from '@noop-build/agent-runtime-contracts/canonical-input'
import type { AgentApproval, AgentTurn, AgentUsage } from './types'

/**
 * Orca/Codex 4-tier permission mode contract: ordered from least to most access.
 */
export type AgentChatPermissionMode =
  | 'ask'
  | 'accept-edits'
  | 'auto'
  | 'full-access'

export const AGENT_CHAT_PERMISSION_MODES = [
  'ask',
  'accept-edits',
  'auto',
  'full-access',
] as const satisfies readonly AgentChatPermissionMode[]

export function isAgentChatPermissionMode(
  value: unknown
): value is AgentChatPermissionMode {
  return AGENT_CHAT_PERMISSION_MODES.some((mode) => mode === value)
}

export function permissionModeLabel(mode: AgentChatPermissionMode): string {
  switch (mode) {
    case 'ask':
      return 'Ask for approval'
    case 'accept-edits':
      return 'Accept edits'
    case 'auto':
      return 'Approve for me'
    case 'full-access':
      return 'Full access'
  }
}

export function permissionModeDescription(
  mode: AgentChatPermissionMode,
  agentId?: string | null
): string {
  switch (mode) {
    case 'ask':
      return agentId === 'claude'
        ? "Asks before edits and commands your settings don't allow"
        : "Asks before edits or commands it isn't already allowed to make"
    case 'accept-edits':
      return agentId === 'antigravity'
        ? 'Approves file edits; asks for the rest'
        : 'Approves file edits and file commands; asks for the rest'
    case 'auto':
      return 'Reviews approval requests for you'
    case 'full-access':
      return agentId === 'codex'
        ? 'Never asks; can edit any file and use the network'
        : 'Never asks before edits or commands'
  }
}

const FILE_EDIT_OR_READ_TOOLS = new Set([
  'edit',
  'multiedit',
  'write',
  'write_file',
  'patch',
  'strreplace',
  'apply_patch',
  'read',
  'read_file',
  'grep',
  'glob',
  'search_files',
])

const DESTRUCTIVE_COMMAND_PATTERN =
  /\b(rm\s+-rf|git\s+reset\s+--hard|git\s+push\s+--force|drop\s+table|sudo\s+)\b/i

/**
 * Resolves an automatic approval `choiceId` when the chat's active permission
 * mode permits auto-approving `approval`, or `null` when user confirmation is required.
 */
export function resolveAutoApprovalChoiceId(
  approval: Pick<AgentApproval, 'action' | 'choices'>,
  mode: AgentChatPermissionMode
): string | null {
  if (mode === 'ask') return null
  // Never pick a standing "always allow" rule choice on the user's behalf.
  const allowChoices = approval.choices.filter(
    (c) => c.decision === 'allow' && c.scope !== 'policy'
  )
  if (allowChoices.length === 0) return null

  const pickOnceOrFirst = () =>
    (
      allowChoices.find((c) => c.scope === 'once') ??
      allowChoices[0]
    )?.choiceId ?? null

  // Always answer once: a session-scoped allow is a standing grant in the agent
  // (e.g. ACP "allow always") that outlives a later switch back to "ask".
  if (mode === 'full-access') {
    return pickOnceOrFirst()
  }

  if (mode === 'accept-edits') {
    if (approval.action.type === 'fileChange') {
      return pickOnceOrFirst()
    }
    if (
      approval.action.type === 'toolCall' &&
      FILE_EDIT_OR_READ_TOOLS.has(approval.action.tool.name.toLowerCase())
    ) {
      return pickOnceOrFirst()
    }
    return null
  }

  // mode === 'auto' ("Approve for me")
  if (approval.action.type === 'fileChange') {
    return pickOnceOrFirst()
  }
  if (approval.action.type === 'command') {
    if (DESTRUCTIVE_COMMAND_PATTERN.test(approval.action.command)) {
      return null
    }
    return pickOnceOrFirst()
  }
  if (approval.action.type === 'toolCall') {
    const args =
      typeof approval.action.arguments === 'object' &&
      approval.action.arguments !== null &&
      !Array.isArray(approval.action.arguments)
        ? (approval.action.arguments as Record<string, unknown>)
        : null
    const cmd =
      typeof args?.command === 'string'
        ? args.command
        : typeof args?.cmd === 'string'
          ? args.cmd
          : null
    if (cmd && DESTRUCTIVE_COMMAND_PATTERN.test(cmd)) {
      return null
    }
    return pickOnceOrFirst()
  }
  return null
}

export type ComposerInteractionMode = 'default' | 'plan' | 'goal'

export type ComposerFollowUpBehavior = 'queue' | 'steer'

export type ComposerSteerChordPreview =
  | ComposerFollowUpBehavior
  | 'steer-queued'

export type ComposerPrimaryActionKind =
  | 'send'
  | 'stop'
  | 'steer'
  | 'queue'
  | 'queue'
  | 'save'

export type ComposerAttachment = {
  id: string
  name: string
  mediaType: string
  url: string
  previewUrl?: string
  pending?: boolean
  byteLength?: number
}

export type ComposerQueuedMessage = {
  id: string
  text: string
  attachments?: ComposerAttachment[]
  pending?: boolean
  error?: string | null
}

export type ComposerContextUsageRow = {
  name: string
  percentage: number
  tokens?: number
  deferred?: boolean
}

export type ComposerContextUsageSummary = {
  /** Integer percentage (0..100+, unclamped above 100 when over limit; ring clamps fill to 0..100) */
  percentage: number
  usedTokens: number
  windowTokens: number
  estimated?: boolean
  rows?: readonly ComposerContextUsageRow[]
}

function trimTrailingPointZero(value: string): string {
  return value.endsWith('.0') ? value.slice(0, -2) : value
}

/**
 * 1:1 port of Orca's `formatContextTokenCount`:
 * `18.6k`, `981.4k`, `1M` (capital M so it never reads as minutes).
 */
export function formatContextTokenCount(tokens: number): string {
  const safe = Math.max(0, tokens)
  if (Math.round(safe / 100) >= 10_000) {
    return `${trimTrailingPointZero((safe / 1_000_000).toFixed(1))}M`
  }
  if (safe >= 1_000) {
    return `${trimTrailingPointZero((safe / 1_000).toFixed(1))}k`
  }
  return String(Math.round(safe))
}

/**
 * FALLBACK ONLY: guesses a context window from the model name. Used when
 * neither the agent's usage report nor the model catalog
 * (`HarnessModelCapabilities.contextWindow`) knows the window.
 */
export function resolveModelContextWindow(modelOrAgent?: string | null): number {
  const normalized = (modelOrAgent ?? '').trim().toLowerCase()
  if (!normalized) return 200_000
  if (normalized.includes('[1m]') || normalized.includes('1m')) {
    return 1_000_000
  }
  if (normalized.includes('gemini')) {
    return 1_000_000
  }
  if (
    normalized.includes('gpt-5') ||
    normalized.includes('gpt-6') ||
    normalized.startsWith('codex')
  ) {
    return 272_000
  }
  return 200_000
}

function rowSharePercentage(tokens: number, windowTokens: number): number {
  return windowTokens > 0
    ? Math.round((Math.max(0, tokens) / windowTokens) * 1000) / 10
    : 0
}

function estimateTokensFromText(text: string): number {
  const trimmed = text.trim()
  if (!trimmed) return 0
  return Math.max(1, Math.ceil(trimmed.length / 4))
}

/**
 * Derives a complete Orca-style `ComposerContextUsageSummary` from live `AgentUsage`,
 * `contextWindowFraction`, or transcript `turns` fallback, so the context window ring
 * is always accurate and informative.
 */
export function deriveContextUsageSummary(input: {
  usage?: AgentUsage | null
  contextWindowFraction?: number | null
  turns?: readonly AgentTurn[]
  modelRef?: string | null
  /** The model's window from the model catalog; preferred over the name-based fallback guess. */
  contextWindow?: number | null
  showZeroWhenEmpty?: boolean
}): ComposerContextUsageSummary | null {
  const catalogWindow =
    input.contextWindow && input.contextWindow > 0 ? input.contextWindow : null
  const defaultWindow =
    catalogWindow ??
    resolveModelContextWindow(input.usage?.modelRef ?? input.modelRef)

  // 1. Canonical AgentUsage snapshot (prefers `last` turn occupancy, like Orca's codex-context-usage)
  if (input.usage) {
    const reportedWindow =
      input.usage.modelContextWindow && input.usage.modelContextWindow > 0
        ? input.usage.modelContextWindow
        : null
    const windowTokens = reportedWindow ?? defaultWindow

    const lastSlice = input.usage.last
    const totalSlice = input.usage.total
    const lastSum =
      lastSlice.inputTokens +
      lastSlice.cachedInputTokens +
      lastSlice.cacheWriteInputTokens +
      lastSlice.outputTokens
    const activeSlice =
      Math.max(lastSlice.totalTokens, lastSum) > 0 ? lastSlice : totalSlice
    const sliceSum =
      activeSlice.inputTokens +
      activeSlice.cachedInputTokens +
      activeSlice.cacheWriteInputTokens +
      activeSlice.outputTokens
    const usedTokens = Math.max(activeSlice.totalTokens, sliceSum)

    if (usedTokens > 0 || reportedWindow !== null) {
      const percentage = Math.round((usedTokens / windowTokens) * 100)
      const cached =
        activeSlice.cachedInputTokens + activeSlice.cacheWriteInputTokens
      const uncachedInput = Math.max(0, activeSlice.inputTokens)
      const output = Math.max(0, activeSlice.outputTokens)
      const freeSpace = Math.max(0, windowTokens - usedTokens)

      const rawCategories = [
        ...(cached > 0 ? [{ name: 'Cached context', tokens: cached }] : []),
        ...(uncachedInput > 0
          ? [{ name: 'Input context', tokens: uncachedInput }]
          : []),
        ...(output > 0 ? [{ name: 'Assistant output', tokens: output }] : []),
        ...(freeSpace > 0 && usedTokens > 0
          ? [{ name: 'Free space', tokens: freeSpace }]
          : []),
      ].sort((a, b) => b.tokens - a.tokens)

      return {
        usedTokens,
        windowTokens,
        percentage,
        estimated: reportedWindow === null && catalogWindow === null,
        rows: rawCategories.map((cat) => ({
          name: cat.name,
          tokens: cat.tokens,
          percentage: rowSharePercentage(cat.tokens, windowTokens),
        })),
      }
    }
  }

  // 2. Fractional context window report (0..1)
  if (
    typeof input.contextWindowFraction === 'number' &&
    Number.isFinite(input.contextWindowFraction)
  ) {
    const clamped = Math.max(0, Math.min(1, input.contextWindowFraction))
    const usedTokens = Math.round(clamped * defaultWindow)
    return {
      usedTokens,
      windowTokens: defaultWindow,
      percentage: Math.round(clamped * 100),
      estimated: false,
    }
  }

  // 3. Transcript-based estimate when turns exist but provider has not emitted usage yet
  const turns = input.turns ?? []
  if (turns.length > 0) {
    let messageTokens = 0
    let toolTokens = 0
    for (const turn of turns) {
      for (const item of turn.items) {
        if (item.type === 'userMessage') {
          for (const part of item.content) {
            if (part.type === 'text') {
              messageTokens += estimateTokensFromText(part.text)
            }
          }
        } else if (item.type === 'agentMessage') {
          messageTokens += estimateTokensFromText(item.text)
        } else if (item.type === 'reasoning') {
          messageTokens += estimateTokensFromText(item.summary.join('\n'))
        } else if (item.type === 'commandExecution') {
          toolTokens +=
            estimateTokensFromText(item.command) +
            estimateTokensFromText(item.output?.preview ?? '')
        } else if (item.type === 'fileChange') {
          toolTokens += estimateTokensFromText(
            item.aggregateDiff?.preview ?? ''
          )
        } else if (item.type === 'toolCall') {
          toolTokens += 48
        }
      }
    }
    const systemBaseline = 2_400
    const usedTokens = systemBaseline + messageTokens + toolTokens
    const percentage = Math.max(
      1,
      Math.round((usedTokens / defaultWindow) * 100)
    )
    const freeSpace = Math.max(0, defaultWindow - usedTokens)
    const categories = [
      { name: 'System & tools', tokens: systemBaseline },
      ...(messageTokens > 0
        ? [{ name: 'Messages', tokens: messageTokens }]
        : []),
      ...(toolTokens > 0
        ? [{ name: 'Tool outputs', tokens: toolTokens }]
        : []),
      ...(freeSpace > 0 ? [{ name: 'Free space', tokens: freeSpace }] : []),
    ].sort((a, b) => b.tokens - a.tokens)

    return {
      usedTokens,
      windowTokens: defaultWindow,
      percentage,
      estimated: true,
      rows: categories.map((cat) => ({
        name: cat.name,
        tokens: cat.tokens,
        percentage: rowSharePercentage(cat.tokens, defaultWindow),
      })),
    }
  }

  // 4. Fresh empty thread: show 0 / window ring so the bottom-right context indicator is always present
  if (input.showZeroWhenEmpty !== false) {
    return {
      usedTokens: 0,
      windowTokens: defaultWindow,
      percentage: 0,
      estimated: false,
      rows: [
        {
          name: 'Free space',
          tokens: defaultWindow,
          percentage: 100,
        },
      ],
    }
  }

  return null
}

export type ComposerSendStateInput = {
  draft: string
  attachments: readonly ComposerAttachment[]
  disabled?: boolean
  sendBlockedReason?: string | null
  isWorking: boolean
  isStopping?: boolean
  canStop?: boolean
  /** If true, keeps Stop visible instead of Send even when draft is non-empty */
  keepStopVisibleWithDraft?: boolean
  /** Behavior when submitting a draft while `isWorking` is true */
  followUpBehavior?: ComposerFollowUpBehavior
  /** Whether the host supports choosing between queue & steer while working */
  offersFollowUpChoice?: boolean
  editSession?: { canSave: boolean }
}

export type ComposerSendState = {
  hasDraft: boolean
  hasPendingAttachment: boolean
  stops: boolean
  primaryAction: ComposerPrimaryActionKind
  sendButtonDisabled: boolean
  sendBlockedReason: string | null
  alternateSend: ComposerFollowUpBehavior | undefined
  chordSteersHead: boolean
}

/**
 * 1:1 port of Orca's `nativeChatComposerSendState` polymorphic button state machine.
 */
export function computeComposerSendState(
  input: ComposerSendStateInput
): ComposerSendState {
  const hasPendingAttachment = input.attachments.some((a) => a.pending)
  const hasDraft =
    input.draft.trim().length > 0 ||
    input.attachments.some((a) => !a.pending)

  if (input.editSession) {
    return {
      hasDraft,
      hasPendingAttachment,
      stops: false,
      primaryAction: 'save',
      sendButtonDisabled:
        Boolean(input.disabled) ||
        hasPendingAttachment ||
        !input.editSession.canSave,
      sendBlockedReason: hasPendingAttachment
        ? 'Wait for attachment upload to finish'
        : (input.sendBlockedReason ?? null),
      alternateSend: undefined,
      chordSteersHead: false,
    }
  }

  const stops =
    input.isWorking &&
    (input.keepStopVisibleWithDraft === true || !hasDraft)

  const blockedReason = hasPendingAttachment
    ? 'Wait for attachment upload to finish'
    : (input.sendBlockedReason ?? null)

  const sendHeld =
    Boolean(input.disabled) ||
    hasPendingAttachment ||
    Boolean(input.sendBlockedReason)

  const sendButtonDisabled = stops
    ? Boolean(input.isStopping) || input.canStop === false
    : sendHeld || !hasDraft

  const followUp = input.followUpBehavior ?? 'queue'
  const offersChoice = input.offersFollowUpChoice !== false && input.isWorking
  const alternateSend: ComposerFollowUpBehavior | undefined = offersChoice
    ? followUp === 'queue'
      ? 'steer'
      : 'queue'
    : undefined

  const primaryAction: ComposerPrimaryActionKind = stops
    ? 'stop'
    : input.isWorking && hasDraft
      ? followUp
      : 'send'

  return {
    hasDraft,
    hasPendingAttachment,
    stops,
    primaryAction,
    sendButtonDisabled,
    sendBlockedReason: stops ? null : blockedReason,
    alternateSend,
    chordSteersHead: alternateSend === 'steer' || !input.isWorking,
  }
}

export type ComposerSlashCommandItem = {
  id: string
  command: string
  label: string
  description: string
  /** Native agent command: choosing it sends `command` to the agent as a prompt. */
  sendAsPrompt?: boolean
}

export const DEFAULT_COMPOSER_SLASH_COMMANDS: readonly ComposerSlashCommandItem[] =
  [
    {
      id: 'plan',
      command: '/plan',
      label: '/plan',
      description: 'Switch to Plan mode to design before making edits',
    },
    {
      id: 'default',
      command: '/default',
      label: '/default',
      description: 'Return to standard Build / Chat mode',
    },
    {
      id: 'goal',
      command: '/goal',
      label: '/goal',
      description: 'Run an autonomous multi-turn objective',
    },
    {
      id: 'permissions',
      command: '/permissions',
      label: '/permissions',
      description: 'Cycle approval and permission policy',
    },
    {
      id: 'model',
      command: '/model',
      label: '/model',
      description: 'Open model and reasoning effort selector',
    },
  ]

function nativeSlashCommand(
  name: string,
  description: string
): ComposerSlashCommandItem {
  return {
    id: `native:${name}`,
    command: `/${name}`,
    label: `/${name}`,
    description,
    sendAsPrompt: true,
  }
}

// Names and descriptions as reported by `grok agent stdio` (ACP available_commands_update).
export const GROK_NATIVE_SLASH_COMMANDS: readonly ComposerSlashCommandItem[] = [
  nativeSlashCommand('compact', 'Compress conversation history to save context window'),
  nativeSlashCommand('context', 'Show context window usage and session stats'),
  nativeSlashCommand('session-info', 'Show session details (model, turns, context usage)'),
]

// Names and descriptions as reported by `copilot --acp --stdio` (ACP available_commands_update).
export const COPILOT_NATIVE_SLASH_COMMANDS: readonly ComposerSlashCommandItem[] = [
  nativeSlashCommand(
    'compact',
    'Summarize conversation history to reduce context window usage'
  ),
  nativeSlashCommand('context', 'Show context window token usage for the current model'),
  nativeSlashCommand('usage', 'Display session usage metrics and statistics'),
  nativeSlashCommand(
    'env',
    'Show loaded environment details (instructions, MCP servers, skills, agents, hooks, plugins, LSPs, extensions)'
  ),
  nativeSlashCommand('review', 'Run code review agent to analyze changes'),
  nativeSlashCommand(
    'security-review',
    'Scan uncommitted changes (staged and unstaged) for security vulnerabilities, or the branch diff when the working tree is clean.'
  ),
  nativeSlashCommand(
    'rubber-duck',
    'Get an independent critique of your current work from the rubber duck agent'
  ),
]

export function matchComposerSlashCommands(
  draft: string,
  commands: readonly ComposerSlashCommandItem[] = DEFAULT_COMPOSER_SLASH_COMMANDS
): ComposerSlashCommandItem[] {
  const trimmedStart = draft.trimStart()
  if (!trimmedStart.startsWith('/') || /\s/.test(trimmedStart)) {
    return []
  }
  const query = trimmedStart.slice(1).toLowerCase()
  return commands.filter(
    (item) =>
      item.command.slice(1).toLowerCase().includes(query) ||
      item.description.toLowerCase().includes(query)
  )
}
export type ComposerSkill = {
  slug: string
  name: string
  description: string
  skillFilePath: string
}

export function composerSkillReferences(text: string, skills?: readonly ComposerSkill[]) {
  if (!skills?.length || !text.includes('$')) return []
  const bySlug = new Map(skills.map((skill) => [skill.slug, skill]))
  return Array.from(skillTokens(text)).flatMap((match) => {
    const skill = bySlug.get(match[1]!)
    return skill ? [{ skill, start: match.index, end: match.index + match[0].length }] : []
  })
}

export function composerSkillQuery(text: string, caret: number) {
  const match = /(?<!\S)\$([\w.-]*)$/.exec(text.slice(0, caret))
  if (!match) return null
  const suffix = /^[\w.-]*/.exec(text.slice(caret))?.[0] ?? ''
  return { query: match[1]!.toLowerCase(), start: match.index, end: caret + suffix.length }
}

export function composerPromptParts(text: string, skills?: readonly ComposerSkill[]) {
  const prompt = text.trim()
  if (!prompt) return []
  const selected = new Set(composerSkillReferences(prompt, skills).map(({ skill }) => skill))
  return [
    { type: 'text' as const, text: prompt },
    ...Array.from(selected, (skill) => ({
      type: 'skill' as const,
      name: skill.slug,
      skillRef: skill.skillFilePath,
    })),
  ]
}
