// Bot and bot-memory records shared by Desktop main (which stores them) and
// the chat UIs (which render them). Types only.
import type { AgentHarnessId } from './harness-catalog.js'

/** A bot avatar's preset palette key. */
export type BotAvatarPalette =
  | 'coral'
  | 'honey'
  | 'lime'
  | 'mint'
  | 'sky'
  | 'violet'
  | 'orchid'
  | 'graphite'

/** A bot avatar (bot.json `avatar`): a preset palette key, or a custom color stored as lowercase `#rrggbb`. */
export type BotAvatarValue = BotAvatarPalette | `#${string}`

export type BotCreatedBy = 'user' | 'system' | `bot:${string}`

export interface BotHarnessConfig {
  claude: {
    tools?: string[]
    allowedTools?: string[]
    disallowedTools?: string[]
    permissionMode?: 'default' | 'acceptEdits' | 'bypassPermissions'
    settings?: Record<string, unknown>
    additionalDirectories?: string[]
    settingSources?: Array<'user' | 'project' | 'local'>
  }
}

export interface BotRecord {
  botId: string
  name: string
  charter: string
  harness: AgentHarnessId
  /** null = the harness's local CLI lane. */
  accountRef: string | null
  modelRef: string | null
  capabilities: string[]
  /** Whether other bots may recruit this bot. Defaults to true. */
  recruitable: boolean
  /** Whether this bot's sessions get Noop's host MCP servers (connectors). On unless false; only an explicit false is stored. */
  hostMcpServers?: boolean
  harnessConfig?: BotHarnessConfig
  createdBy: BotCreatedBy
  /** One sentence shown beside the bot in the picker; set by the user or a template, then kept current by the bot from its memory. */
  intro?: string
  /** Optional avatar for the UI: a single emoji. */
  emoji?: string
  /** Optional accent color for the UI, `#rrggbb`. */
  color?: string
  /** Optional avatar: a palette key or a custom `#rrggbb` color; absent = derived from the botId in the UI. */
  avatar?: BotAvatarValue
  /** A team member recruited by harness (`recruit --agent`): hidden from the user's bot list, deleted with its team. */
  temporary?: boolean
  createdAt: string
  updatedAt: string
}

export interface CreateBotInput {
  name: string
  charter?: string
  harness: AgentHarnessId
  accountRef?: string | null
  modelRef?: string | null
  capabilities?: string[]
  recruitable?: boolean
  hostMcpServers?: boolean
  harnessConfig?: BotHarnessConfig
  createdBy: BotCreatedBy
  intro?: string
  emoji?: string
  color?: string
  avatar?: BotAvatarValue
  temporary?: boolean
}

export type UpdateBotPatch = Partial<
  Pick<
    BotRecord,
    | 'name'
    | 'charter'
    | 'harness'
    | 'accountRef'
    | 'modelRef'
    | 'capabilities'
    | 'recruitable'
    | 'hostMcpServers'
    | 'intro'
    | 'harnessConfig'
    | 'emoji'
    | 'color'
    | 'avatar'
  >
>

export interface BotLoadProblem {
  botId: string
  path: string
  error: string
}

export interface BotListResult {
  bots: BotRecord[]
  /** Bot folders whose bot.json is missing, unreadable, or invalid. They are skipped. */
  problems: BotLoadProblem[]
}

export interface BotTemplate {
  templateId: string
  name: string
  emoji: string
  color: string
  charter: string
  /** One sentence shown beside the bot in the picker. */
  intro: string
  capabilities: string[]
  /** Harness the UI preselects. The user's default harness is used when it is not connected. */
  suggestedHarness: AgentHarnessId
}

export type MemoryLayer = 'user' | 'bot'

export type MemoryTarget = { layer: 'user' } | { layer: 'bot'; botId: string }

export type MemoryOperation =
  | { action: 'add'; content: string }
  /** Replace the unique span `oldText` inside one entry, or the whole entry `entryId`. */
  | { action: 'patch'; oldText?: string; entryId?: string; content: string }
  | { action: 'remove'; oldText?: string; entryId?: string }

export interface MemoryEntry {
  /** Content hash; stable while the entry text is unchanged. */
  id: string
  text: string
}

export interface MemoryEvent {
  id: string
  ts: string
  layer: MemoryLayer
  /** Owner bot for the bot layer; the writing bot (or null for the user) for the user layer. */
  botId: string | null
  by: 'user' | `bot:${string}`
  op: 'add' | 'patch' | 'remove' | 'batch' | 'undo'
  operations?: MemoryOperation[]
  before: string
  after: string
  threadId?: string
  /** Set on `undo` events: the event that was undone. */
  undoOf?: string
}
