import type { BotHarnessConfig } from './bots.js'
import type {
  CapabilityRef,
  CanonicalJsonSchema,
  ModelRef,
} from './canonical-input.js'

export const EXECUTION_PROFILE_VERSION = '1' as const

const CWD_WORKSPACE_REF_PREFIX = 'cwd:'

/**
 * A workspaceRef that carries its own absolute directory (hex-encoded, to fit
 * the opaque ref pattern), so a thread can run in any folder (thread/start
 * `cwd`) without a project catalog entry or a runtime restart.
 */
export function cwdWorkspaceRef(cwd: string): string {
  const hex = Array.from(new TextEncoder().encode(cwd), (byte) =>
    byte.toString(16).padStart(2, '0')
  ).join('')
  return `${CWD_WORKSPACE_REF_PREFIX}${hex}`
}

/** The directory a cwdWorkspaceRef carries, or null for any other workspaceRef. */
export function cwdFromWorkspaceRef(workspaceRef: string): string | null {
  if (!workspaceRef.startsWith(CWD_WORKSPACE_REF_PREFIX)) return null
  const hex = workspaceRef.slice(CWD_WORKSPACE_REF_PREFIX.length)
  const bytes = Uint8Array.from(hex.match(/../g) ?? [], (pair) => Number.parseInt(pair, 16))
  return new TextDecoder().decode(bytes)
}

export type ApprovalPolicy = {
  policyRef: string
  reviewerRef?: string
}

export type BudgetPolicy = {
  maxTokens?: number
  maxMilliseconds?: number
}

export type ExecutionProfile = {
  profileVersion: typeof EXECUTION_PROFILE_VERSION
  driver: {
    driverId: string
    requiredContractVersion: string
    configRef?: string
  }
  modelRef?: ModelRef
  workspaceRef: string
  approvalPolicy: ApprovalPolicy
  toolGrants: CapabilityRef[]
  mcpServerRefs: string[]
  credentialRefs: string[]
  budget?: BudgetPolicy
  /**
   * Per-session instructions from the host (a Noop bot's identity and memory
   * digest). Drivers deliver them through the harness's own instruction
   * channel (Claude system-prompt append, Codex developer instructions) or,
   * where there is none, fenced before the first user turn. Never written to
   * harness config files.
   */
  instructions?: string
  harnessConfig?: BotHarnessConfig
  /**
   * The Noop bot's ai-memory environment, set only while ai-memory is on.
   * Drivers start the harness process for this session with these variables,
   * so every ai-memory client in it (native hooks, generated plugins, the MCP
   * bridge) records into the bot's workspace and project.
   */
  aiMemoryEnv?: AiMemoryEnv
}

/**
 * `AI_MEMORY_WORKSPACE` / `AI_MEMORY_PROJECT` pin the scope ahead of every
 * marker rule. `AI_MEMORY_HOME` names Noop's marker home whose only setting
 * turns on the session-start brief.
 */
export type AiMemoryEnv = {
  AI_MEMORY_WORKSPACE: string
  AI_MEMORY_PROJECT: string
  AI_MEMORY_HOME: string
}

const string = (): CanonicalJsonSchema => ({ type: 'string' })
const array = (items: CanonicalJsonSchema): CanonicalJsonSchema => ({
  type: 'array',
  items,
})
const object = (
  properties: Record<string, CanonicalJsonSchema>,
  required: readonly string[] = []
): CanonicalJsonSchema => ({
  type: 'object',
  additionalProperties: false,
  properties,
  required,
})

export const BOT_HARNESS_CONFIG_SCHEMA = object({
  claude: object({
    tools: array(string()),
    allowedTools: array(string()),
    disallowedTools: array(string()),
    permissionMode: { enum: ['default', 'acceptEdits', 'bypassPermissions'] },
    settings: { type: 'object', additionalProperties: true },
    additionalDirectories: array(string()),
    settingSources: array({ enum: ['user', 'project', 'local'] }),
  }),
}, ['claude'])
