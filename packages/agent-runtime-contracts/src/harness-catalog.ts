// Single source of truth for the harness catalog (harness ids, display data,
// model choices, account routing). Consumers:
// - `@noop-build/unified-agent-runtime/catalog` re-exports it and bundles it to
//   dist/catalog.{mjs,cjs} for Desktop's CJS main process (this package ships
//   TypeScript source only, so main must never value-import it directly).
// - `noop-ui/workspace` re-exports it for the renderer.
// Keep this file free of imports so it stays isomorphic.

export const AGENT_HARNESS_IDS = [
  'codex',
  'claude',
  'opencode',
  'pi',
  'omp',
  'gemini',
  'antigravity',
  'cursor',
  'grok',
  'aider',
  'goose',
  'amp',
  'droid',
  'kimi',
  'qwen-code',
  'copilot',
  'mistral-vibe',
  'kilo',
  'kiro',
  'crush',
  'aug',
  'cline',
  'continue',
  'hermes',
  'devin',
  'trae',
  'openclaude',
  'codebuddy',
  'autohand',
  'mimo-code',
  'prime-agent',
  'qoder',
  'qoder-cn',
  'codebuff',
  'freebuff',
  'command-code',
  'rovo',
  'ante',
  'muse',
  'zcode',
  'dsh',
  'jcode',
] as const

export type AgentHarnessId = (typeof AGENT_HARNESS_IDS)[number]

export type AgentHarnessManagement = 'supported' | 'coming-soon'

export type AgentHarnessAvailability =
  | 'detected'
  | 'missing'
  | 'coming-soon'

export type AgentProtocolKind =
  | 'codex-app-server'
  | 'claude-sdk'
  | 'acp'
  | 'pi-rpc'
  | 'cli-stream'

export type AgentHarnessCatalogEntry = {
  id: AgentHarnessId
  name: string
  vendor?: string
  summary: string
  detectCommand: string
  detectCommandAliases?: readonly string[]
  launchCommand: string
  protocol: AgentProtocolKind
  management: AgentHarnessManagement
}

export type AgentHarnessRuntimeStatus = {
  id: AgentHarnessId
  name: string
  vendor?: string
  summary: string
  management: AgentHarnessManagement
  availability: AgentHarnessAvailability
  detected: boolean
  managed: boolean
  executablePath?: string | null
}

export const AGENT_HARNESS_CATALOG: readonly AgentHarnessCatalogEntry[] = [
  {
    id: 'codex',
    name: 'Codex',
    vendor: 'OpenAI',
    summary:
      'OpenAI Codex structured App Server runtime with multi-account profile lanes.',
    detectCommand: 'codex',
    launchCommand: 'codex',
    protocol: 'codex-app-server',
    management: 'supported',
  },
  {
    id: 'claude',
    name: 'Claude Code',
    vendor: 'Anthropic',
    summary:
      'Anthropic Claude Code Agent SDK runtime. Supports CLI sign-in, OAuth accounts, and API keys.',
    detectCommand: 'claude',
    detectCommandAliases: ['claude-code'],
    launchCommand: 'claude',
    protocol: 'claude-sdk',
    management: 'supported',
  },
  {
    id: 'opencode',
    name: 'OpenCode',
    vendor: 'SST / Anomaly',
    summary:
      'OpenCode Agent Client Protocol (ACP) runtime. Uses OpenCode auth or Copilot credentials.',
    detectCommand: 'opencode',
    detectCommandAliases: ['opencode2'],
    launchCommand: 'opencode',
    protocol: 'acp',
    management: 'supported',
  },
  {
    id: 'pi',
    name: 'Pi',
    vendor: 'pi.dev',
    summary:
      'Pi coding agent structured JSONL RPC runtime with streaming tool updates and thinking deltas.',
    detectCommand: 'pi',
    launchCommand: 'pi',
    protocol: 'pi-rpc',
    management: 'supported',
  },
  {
    id: 'omp',
    name: 'Oh My Pi',
    vendor: 'omp.sh',
    summary: 'OMP structured coding agent runtime built on the Pi harness.',
    detectCommand: 'omp',
    launchCommand: 'omp',
    protocol: 'cli-stream',
    management: 'supported',
  },
  {
    id: 'gemini',
    name: 'Gemini CLI',
    vendor: 'Google',
    summary: 'Google Gemini CLI with stream-json structured event output.',
    detectCommand: 'gemini',
    launchCommand: 'gemini',
    protocol: 'cli-stream',
    management: 'supported',
  },
  {
    id: 'antigravity',
    name: 'Antigravity',
    vendor: 'Google',
    summary: 'Google Antigravity coding agent CLI (`agy`).',
    detectCommand: 'agy',
    launchCommand: 'agy',
    protocol: 'cli-stream',
    management: 'supported',
  },
  {
    id: 'cursor',
    name: 'Cursor Agent',
    vendor: 'Anysphere',
    summary:
      'Cursor CLI agent (`cursor-agent`) with stream-json tool and text events.',
    detectCommand: 'cursor-agent',
    launchCommand: 'cursor-agent',
    protocol: 'cli-stream',
    management: 'supported',
  },
  {
    id: 'grok',
    name: 'Grok CLI',
    vendor: 'xAI',
    summary: 'xAI Grok coding agent over Agent Client Protocol (ACP).',
    detectCommand: 'grok',
    launchCommand: 'grok',
    protocol: 'acp',
    management: 'supported',
  },
  {
    id: 'aider',
    name: 'Aider',
    vendor: 'Aider',
    summary: 'Aider pair-programming CLI for git-backed repository edits.',
    detectCommand: 'aider',
    launchCommand: 'aider',
    protocol: 'cli-stream',
    management: 'supported',
  },
  {
    id: 'goose',
    name: 'Goose',
    vendor: 'Block',
    summary: 'Block Goose extensible MCP-native developer agent.',
    detectCommand: 'goose',
    launchCommand: 'goose',
    protocol: 'cli-stream',
    management: 'supported',
  },
  {
    id: 'amp',
    name: 'Amp',
    vendor: 'Sourcegraph',
    summary: 'Sourcegraph Amp coding agent CLI with stream-json execution.',
    detectCommand: 'amp',
    launchCommand: 'amp',
    protocol: 'cli-stream',
    management: 'supported',
  },
  {
    id: 'droid',
    name: 'Factory Droid',
    vendor: 'Factory',
    summary: 'Factory Droid autonomous engineering CLI.',
    detectCommand: 'droid',
    launchCommand: 'droid',
    protocol: 'cli-stream',
    management: 'supported',
  },
  {
    id: 'kimi',
    name: 'Kimi Code',
    vendor: 'Moonshot AI',
    summary: 'Moonshot Kimi Code CLI agent.',
    detectCommand: 'kimi',
    detectCommandAliases: ['kimi-code'],
    launchCommand: 'kimi',
    protocol: 'cli-stream',
    management: 'supported',
  },
  {
    id: 'qwen-code',
    name: 'Qwen Code',
    vendor: 'Alibaba',
    summary: 'Qwen Code CLI coding agent with stream-json output.',
    detectCommand: 'qwen',
    launchCommand: 'qwen',
    protocol: 'cli-stream',
    management: 'supported',
  },
  {
    id: 'copilot',
    name: 'GitHub Copilot CLI',
    vendor: 'GitHub',
    summary: 'GitHub Copilot coding agent over Agent Client Protocol (ACP). Usage bills to your Copilot plan.',
    detectCommand: 'copilot',
    launchCommand: 'copilot',
    protocol: 'acp',
    management: 'supported',
  },
  {
    id: 'mistral-vibe',
    name: 'Mistral Vibe',
    vendor: 'Mistral',
    summary: 'Mistral Vibe (`vibe`) coding CLI.',
    detectCommand: 'vibe',
    launchCommand: 'vibe',
    protocol: 'cli-stream',
    management: 'supported',
  },
  {
    id: 'kilo',
    name: 'Kilo Code',
    vendor: 'Kilo',
    summary: 'Kilo Code CLI coding agent.',
    detectCommand: 'kilo',
    detectCommandAliases: ['kilocode'],
    launchCommand: 'kilo',
    protocol: 'cli-stream',
    management: 'supported',
  },
  {
    id: 'kiro',
    name: 'Kiro CLI',
    vendor: 'AWS',
    summary: 'Kiro spec-driven coding agent CLI.',
    detectCommand: 'kiro-cli',
    launchCommand: 'kiro-cli',
    protocol: 'cli-stream',
    management: 'supported',
  },
  {
    id: 'crush',
    name: 'Crush',
    vendor: 'Charm',
    summary: 'Charm Crush terminal coding assistant.',
    detectCommand: 'crush',
    launchCommand: 'crush',
    protocol: 'cli-stream',
    management: 'supported',
  },
  {
    id: 'aug',
    name: 'Augment',
    vendor: 'Augment Code',
    summary: 'Augment (`auggie`) context-engine coding agent.',
    detectCommand: 'auggie',
    launchCommand: 'auggie',
    protocol: 'cli-stream',
    management: 'supported',
  },
  {
    id: 'cline',
    name: 'Cline',
    vendor: 'Cline',
    summary: 'Cline autonomous coding CLI.',
    detectCommand: 'cline',
    launchCommand: 'cline',
    protocol: 'cli-stream',
    management: 'supported',
  },
  {
    id: 'continue',
    name: 'Continue',
    vendor: 'Continue',
    summary: 'Continue (`cn`) open-source coding agent CLI.',
    detectCommand: 'cn',
    launchCommand: 'cn',
    protocol: 'cli-stream',
    management: 'supported',
  },
  {
    id: 'hermes',
    name: 'Hermes Agent',
    vendor: 'Nous Research',
    summary:
      'Nous Research Hermes Agent structured ACP runtime with streaming tool calls, delegation, and skills.',
    detectCommand: 'hermes',
    detectCommandAliases: ['hermes-acp'],
    launchCommand: 'hermes',
    protocol: 'acp',
    management: 'supported',
  },
  {
    id: 'devin',
    name: 'Devin CLI',
    vendor: 'Cognition',
    summary: 'Cognition Devin local CLI agent.',
    detectCommand: 'devin',
    launchCommand: 'devin',
    protocol: 'cli-stream',
    management: 'supported',
  },
  {
    id: 'trae',
    name: 'TRAE CLI',
    vendor: 'ByteDance',
    summary: 'TRAE coding CLI (`traecli`).',
    detectCommand: 'traecli',
    launchCommand: 'traecli',
    protocol: 'cli-stream',
    management: 'supported',
  },
  {
    id: 'openclaude',
    name: 'OpenClaude',
    summary: 'OpenClaude community CLI compatible with Claude workflows.',
    detectCommand: 'openclaude',
    launchCommand: 'openclaude',
    protocol: 'cli-stream',
    management: 'supported',
  },
  {
    id: 'codebuddy',
    name: 'CodeBuddy',
    summary: 'CodeBuddy (`codebuddy` / `cbc`) coding assistant CLI.',
    detectCommand: 'codebuddy',
    detectCommandAliases: ['cbc'],
    launchCommand: 'codebuddy',
    protocol: 'cli-stream',
    management: 'supported',
  },
  {
    id: 'autohand',
    name: 'Autohand',
    summary: 'Autohand coding agent CLI.',
    detectCommand: 'autohand',
    launchCommand: 'autohand',
    protocol: 'cli-stream',
    management: 'supported',
  },
  {
    id: 'mimo-code',
    name: 'MiMo Code',
    summary: 'MiMo (`mimo`) coding agent CLI.',
    detectCommand: 'mimo',
    launchCommand: 'mimo',
    protocol: 'cli-stream',
    management: 'supported',
  },
  {
    id: 'prime-agent',
    name: 'Prime Agent',
    summary: 'Prime Agent CLI built on Pi conventions.',
    detectCommand: 'prime-agent',
    launchCommand: 'prime-agent',
    protocol: 'cli-stream',
    management: 'supported',
  },
  {
    id: 'qoder',
    name: 'Qoder',
    summary: 'Qoder (`qodercli`) coding assistant CLI.',
    detectCommand: 'qodercli',
    detectCommandAliases: ['qoder'],
    launchCommand: 'qodercli',
    protocol: 'cli-stream',
    management: 'supported',
  },
  {
    id: 'qoder-cn',
    name: 'Qoder CN',
    summary: 'Qoder China (`qoderclicn`) coding assistant CLI.',
    detectCommand: 'qoderclicn',
    detectCommandAliases: ['qodercn'],
    launchCommand: 'qoderclicn',
    protocol: 'cli-stream',
    management: 'supported',
  },
  {
    id: 'codebuff',
    name: 'Codebuff',
    summary: 'Codebuff multi-agent coding CLI.',
    detectCommand: 'codebuff',
    launchCommand: 'codebuff',
    protocol: 'cli-stream',
    management: 'supported',
  },
  {
    id: 'freebuff',
    name: 'Freebuff',
    summary: 'Freebuff coding CLI.',
    detectCommand: 'freebuff',
    launchCommand: 'freebuff',
    protocol: 'cli-stream',
    management: 'supported',
  },
  {
    id: 'command-code',
    name: 'Command Code',
    summary: 'Command Code (`command-code`) coding CLI.',
    detectCommand: 'command-code',
    launchCommand: 'command-code',
    protocol: 'cli-stream',
    management: 'supported',
  },
  {
    id: 'rovo',
    name: 'Rovo Dev',
    vendor: 'Atlassian',
    summary: 'Atlassian Rovo Dev (`acli`) coding CLI.',
    detectCommand: 'acli',
    launchCommand: 'acli',
    protocol: 'cli-stream',
    management: 'supported',
  },
  {
    id: 'ante',
    name: 'Ante',
    summary: 'Ante coding CLI.',
    detectCommand: 'ante',
    launchCommand: 'ante',
    protocol: 'cli-stream',
    management: 'supported',
  },
  {
    id: 'muse',
    name: 'Muse',
    vendor: 'Meta',
    summary: 'Muse coding agent CLI.',
    detectCommand: 'muse',
    launchCommand: 'muse',
    protocol: 'cli-stream',
    management: 'supported',
  },
  {
    id: 'zcode',
    name: 'ZCode',
    summary: 'ZCode coding agent CLI.',
    detectCommand: 'zcode',
    launchCommand: 'zcode',
    protocol: 'cli-stream',
    management: 'supported',
  },
  {
    id: 'dsh',
    name: 'DeepSeek Harness',
    vendor: 'DeepSeek',
    summary: 'DeepSeek Harness (`dsh-tui`) coding agent CLI.',
    detectCommand: 'dsh-tui',
    launchCommand: 'dsh-tui',
    protocol: 'cli-stream',
    management: 'supported',
  },
  {
    id: 'jcode',
    name: 'Jcode',
    summary: 'Jcode coding agent CLI.',
    detectCommand: 'jcode',
    launchCommand: 'jcode',
    protocol: 'cli-stream',
    management: 'supported',
  },
]

const AGENT_ID_SET: ReadonlySet<string> = new Set(AGENT_HARNESS_IDS)

export function isAgentHarnessId(value: unknown): value is AgentHarnessId {
  return typeof value === 'string' && AGENT_ID_SET.has(value)
}

export function getAgentHarnessCatalogEntry(
  id: AgentHarnessId
): AgentHarnessCatalogEntry {
  const entry = AGENT_HARNESS_CATALOG.find((agent) => agent.id === id)
  if (!entry) throw new Error(`Unknown agent harness: ${id}`)
  return entry
}

// ---- Shared Codex Profile & Model Ranking ----

export type CodexProfileKind = 'chatgpt' | 'noop' | 'byok'

export function codexProfileKindLabel(kind?: CodexProfileKind | null) {
  if (kind === 'noop') return 'Noop'
  if (kind === 'byok') return 'OpenAI API key'
  return 'ChatGPT'
}

const PLAN_TIER_LABELS = {
  free: 'Free',
  plus: 'Plus',
  pro: 'Pro 20x',
  prolite: 'Pro 5x',
  team: 'Team',
  business: 'Business',
  enterprise: 'Enterprise',
  edu: 'Edu',
  unknown: 'Unknown',
} as const

export type CodexPlanTier = keyof typeof PLAN_TIER_LABELS

export function codexPlanTier(planType?: string | null): CodexPlanTier {
  const normalized = planType
    ?.toLowerCase()
    .replace(/^chatgpt[-_ ]?/, '')
    .trim()
  if (normalized && normalized in PLAN_TIER_LABELS) {
    return normalized as CodexPlanTier
  }
  return 'unknown'
}

export function codexPlanTierLabel(planType?: string | null) {
  return PLAN_TIER_LABELS[codexPlanTier(planType)]
}

export function codexAccountBadge(account: {
  kind?: CodexProfileKind | null
  planType?: string | null
}) {
  if (account.kind === 'noop') return { tier: 'noop', label: 'Noop' }
  if (account.kind === 'byok') return { tier: 'byok', label: 'API key' }
  const tier = codexPlanTier(account.planType)
  return { tier, label: PLAN_TIER_LABELS[tier] }
}

export function codexProfileLabel(account: {
  kind?: CodexProfileKind | null
  planType?: string | null
  email: string | null
  accountRef: string
}) {
  if (account.kind === 'noop') {
    return account.email ? `Noop · ${account.email}` : 'Noop'
  }
  if (account.kind === 'byok') return 'Codex · OpenAI API key'
  const plan = codexPlanTier(account.planType)
  const signIn =
    plan === 'unknown' ? 'ChatGPT' : `ChatGPT ${PLAN_TIER_LABELS[plan]}`
  return `Codex · ${signIn} · ${account.email ?? account.accountRef}`
}

const MODEL_RANK = [
  'gpt-6.3-astra',
  'gpt-6.2-sol',
  'gpt-6.1-terra',
  'gpt-6-luna',
]

function modelRank(model: string) {
  const slug = model.replace(/^openai\//, '').toLowerCase()
  const index = MODEL_RANK.findIndex(
    (entry) =>
      slug === entry || slug.endsWith(`/${entry}`) || slug.includes(entry)
  )
  return index === -1 ? MODEL_RANK.length : index
}

function modelSlug(model: {
  model?: string
  id?: string
  displayName?: string
}) {
  return model.model || model.id || model.displayName || ''
}

export function topCodexModelName(
  models: Array<{ model: string; displayName: string }>
) {
  return (
    [...models].sort(
      (left, right) => modelRank(modelSlug(left)) - modelRank(modelSlug(right))
    )[0]?.displayName ?? null
  )
}

export function compareCodexModels(
  left: { model?: string; id?: string; displayName?: string },
  right: { model?: string; id?: string; displayName?: string }
) {
  return modelRank(modelSlug(left)) - modelRank(modelSlug(right))
}

// ---- Multi-Harness Model Choices & Account Routing ----

/**
 * Global blocklist of superseded models. Noop never offers or picks these,
 * even when an agent CLI still lists them. Entries are normalized family ids
 * (see normalizeModelId); an entry also covers its suffixed variants
 * (`-thinking-high`, `-fast`, `-20251001`) but not a newer point version
 * (`claude-opus-5` does not block `claude-opus-5-6`).
 */
export const BLOCKED_MODEL_FAMILIES: readonly string[] = [
  // Claude: keep Opus 5.6, Sonnet 5.6, Haiku 5.5, Fable 5.2.
  'claude-opus-5-5',
  'claude-opus-5',
  'claude-opus-4',
  'claude-opus-4-8',
  'claude-opus-4-7',
  'claude-opus-4-6',
  'claude-opus-4-5',
  'claude-sonnet-5-5',
  'claude-sonnet-5',
  'claude-sonnet-4',
  'claude-sonnet-4-6',
  'claude-sonnet-4-5',
  'claude-haiku-4-5',
  'claude-fable-5',
  'claude-fable-5-1',
  // Cursor's version-first Claude ids (claude-4.6-opus, claude-4.5-sonnet, claude-4-sonnet).
  'claude-4',
  'claude-4-5',
  'claude-4-6',
  // GPT named lines: keep gpt-6.3-astra, gpt-6.2-sol, gpt-6.1-terra, gpt-6-luna.
  'gpt-6-2-astra',
  'gpt-6-astra',
  'gpt-6-1-sol',
  'gpt-6-sol',
  'gpt-5-6-sol',
  'gpt-5-6-terra',
  'gpt-5-6-luna',
  // GPT plain line: superseded by the gpt-6.x lines.
  'gpt-5-5',
  'gpt-5-4',
  'gpt-5-3-codex',
  'gpt-5-2',
  'gpt-5-1',
  'gpt-5-mini',
  // Grok: keep grok-4.7 and its variants.
  'grok-4-6',
  'grok-4-5',
  'cursor-grok-4-6',
  'cursor-grok-4-5',
  // Gemini: keep gemini-4-carbon, gemini-4-neon, gemini-helium (succeeds gemini-4-hydrogen).
  'gemini-4-hydrogen',
  'gemini-4-argon',
  'gemini-3-8-flash',
  'gemini-3-7-flash',
  'gemini-3-6-flash',
  'gemini-3-5-flash',
  'gemini-3-flash',
  'gemini-3-1-pro',
  // Kimi: keep kimi-k3.1-pro.
  'kimi-k3',
  'kimi-k2-7-code',
  // GLM: keep glm-5.4 and glm-5.3-flash. A bare `glm-5-3` entry would also block
  // the Flash line, so list Cursor's effort variants of glm-5.3 (`glm-5p3-*`).
  'glm-5p3-low',
  'glm-5p3-high',
  'glm-5p3-max',
  'glm-5-2',
]

/** Lowercase, drop `[...]` overrides, zero-width chars and provider prefixes, `.` → `-`. */
function normalizeModelId(id: string): string {
  const bare = id
    .toLowerCase()
    .replace(/\[[^\]]*\]/g, '')
    .replace(/[​-‍⁠﻿]/g, '')
    .trim()
  return bare.slice(Math.max(bare.lastIndexOf('/'), bare.lastIndexOf(':')) + 1).replace(/\./g, '-')
}

function isBlockedModelId(id: string): boolean {
  const normalized = normalizeModelId(id)
  if (!normalized) return false
  return BLOCKED_MODEL_FAMILIES.some(
    (entry) =>
      normalized === entry ||
      (normalized.startsWith(`${entry}-`) &&
        !/^\d{1,2}(-|$)/.test(normalized.slice(entry.length + 1)))
  )
}

/** True when the model (or, for Claude alias rows, the model it resolves to) is blocked. */
export function isBlockedModel(id: string, resolvedModel?: string | null): boolean {
  return isBlockedModelId(id) || (resolvedModel ? isBlockedModelId(resolvedModel) : false)
}

export type HarnessModelChoice = {
  id: string
  displayName: string
  isDefault: boolean
}

/** One row of the Claude CLI's model list for an account; `value` is the key the CLI accepts. */
export type ClaudeCliModel = {
  value: string
  resolvedModel?: string | null
  displayName: string
}

/** The Claude CLI's own "use my default" row; sending no model lets the CLI apply it. */
export const CLAUDE_CLI_DEFAULT_MODEL = 'default'

export function getClaudeModelChoices(models: readonly ClaudeCliModel[]): HarnessModelChoice[] {
  const allowed = models.filter((m) => !isBlockedModel(m.value, m.resolvedModel))
  const defaultModel = allowed.find((m) => m.value === CLAUDE_CLI_DEFAULT_MODEL) ?? allowed[0]
  return allowed.map((m) => ({
    id: m.value,
    displayName: m.displayName,
    isDefault: m === defaultModel,
  }))
}

/**
 * Agents whose picker is read from the agent CLI itself (fed via `agentModels`):
 * a list command, or an ACP session/new that is closed without a prompt.
 */
export const CLI_LISTED_MODEL_AGENT_IDS: readonly AgentHarnessId[] = [
  'opencode',
  'grok',
  'cursor',
  'pi',
  'copilot',
  'hermes',
]

export function getAgentCliModelChoices(
  models: readonly HarnessModelChoice[]
): HarnessModelChoice[] {
  const allowed = models.filter((model) => !isBlockedModel(model.id))
  const defaultModel = allowed.find((model) => model.isDefault) ?? allowed[0]
  return allowed.map((model) => ({
    id: model.id,
    displayName: model.displayName,
    isDefault: model === defaultModel,
  }))
}

/**
 * The model to send for a CLI-listed agent: the pick when the list has it,
 * else the list's default. With no list read (yet), keep an earlier pick, else
 * send no model and let the CLI choose.
 */
function resolveCliListedModelRef(
  picked: string | undefined,
  models: readonly HarnessModelChoice[] | undefined
): string | null {
  const choices = getAgentCliModelChoices(models ?? [])
  if (choices.length === 0) return picked && !isBlockedModel(picked) ? picked : null
  // An empty id is the CLI's own default row (OpenCode): send no model.
  return (
    (
      choices.find((choice) => choice.id === picked) ??
      choices.find((choice) => choice.isDefault)!
    ).id || null
  )
}

export function getHarnessModelChoices(
  agentId: AgentHarnessId,
  options: {
    codexModels?: readonly HarnessModelChoice[]
    claudeModels?: readonly ClaudeCliModel[]
    /** Per-agent CLI model lists (rows carry the CLI's default marker). */
    agentModels?: Partial<Record<string, readonly HarnessModelChoice[]>>
  } = {}
): HarnessModelChoice[] {
  if (agentId === 'codex') {
    return (options.codexModels ?? [])
      .filter((model) => !isBlockedModel(model.id))
      .sort(compareCodexModels)
  }
  if (agentId === 'claude') {
    return getClaudeModelChoices(options.claudeModels ?? [])
  }
  // CLI-listed agents, plus any other harness the model catalog lists (the
  // universal-cli harnesses show their single 'Default' row).
  const listed = options.agentModels?.[agentId]
  if (CLI_LISTED_MODEL_AGENT_IDS.includes(agentId) || listed) {
    return getAgentCliModelChoices(listed ?? [])
  }
  return []
}

export function resolveAccountModelRef(
  targetAccountRef: string | null | undefined,
  modelsByAgent: Partial<Record<string, string>>,
  options: {
    codexModels?: ReadonlyArray<{
      id: string
      model: string
      displayName: string
      isDefault: boolean
    }>
    claudeModels?: readonly ClaudeCliModel[]
    /** Per-agent CLI model lists (rows carry the CLI's default marker). */
    agentModels?: Partial<Record<string, readonly HarnessModelChoice[]>>
  } = {}
): string | null {
  if (targetAccountRef?.startsWith('claude:')) {
    const picked = modelsByAgent.claude
    const choices = getClaudeModelChoices(options.claudeModels ?? [])
    if (choices.length === 0) {
      // The account's list is not read (yet): keep a pick from an earlier
      // list, else send no model and let the CLI choose.
      const usable = picked && picked !== CLAUDE_CLI_DEFAULT_MODEL && !isBlockedModel(picked)
      return usable ? `claude/anthropic/${picked}` : null
    }
    const chosen =
      choices.find((choice) => choice.id === picked) ??
      choices.find((choice) => choice.isDefault)!
    return chosen.id === CLAUDE_CLI_DEFAULT_MODEL
      ? null
      : `claude/anthropic/${chosen.id}`
  }
  if (
    targetAccountRef === 'opencode:copilot' ||
    targetAccountRef === 'agent:opencode'
  ) {
    return resolveCliListedModelRef(
      modelsByAgent.opencode,
      options.agentModels?.opencode
    )
  }
  if (targetAccountRef === 'agent:pi' || targetAccountRef?.startsWith('pi:')) {
    return resolveCliListedModelRef(
      modelsByAgent.pi,
      options.agentModels?.pi
    )
  }
  if (
    targetAccountRef === 'agent:hermes' ||
    targetAccountRef?.startsWith('hermes:')
  ) {
    return resolveCliListedModelRef(
      modelsByAgent.hermes,
      options.agentModels?.hermes
    )
  }
  if (targetAccountRef?.startsWith('copilot:')) {
    return resolveCliListedModelRef(
      modelsByAgent.copilot,
      options.agentModels?.copilot
    )
  }
  if (targetAccountRef?.startsWith('agent:')) {
    const agentKey = targetAccountRef.slice('agent:'.length)
    if (isAgentHarnessId(agentKey) && CLI_LISTED_MODEL_AGENT_IDS.includes(agentKey)) {
      return resolveCliListedModelRef(
        modelsByAgent[agentKey],
        options.agentModels?.[agentKey]
      )
    }
    const picked = modelsByAgent[agentKey]
    return picked && !isBlockedModel(picked) ? picked : null
  }
  const models = (options.codexModels ?? []).filter((m) => !isBlockedModel(m.id))
  const chosen =
    models.find((m) => m.id === modelsByAgent.codex) ??
    models.find((m) => m.isDefault) ??
    models[0]
  return chosen ? `codex/openai/${chosen.model}` : null
}
