import {
  createAcpDriverDescriptor,
  type AcpAgentDriverConfig,
  type AcpAgentProfile,
} from './acp-agent-driver.js'
import {
  hermesAcpArgs,
  hermesRoutesToCopilot,
  hermesSpawnEnvironment,
  isExplicitHermesProviderRef,
  stripHermesPrefix,
} from '../../harness-environment.js'

export const HERMES_DRIVER_DESCRIPTOR = createAcpDriverDescriptor('hermes')

export type HermesAcpDriverConfig = AcpAgentDriverConfig & {
  /** Parent of the managed Hermes home, used when the user's own Hermes has no setup (Copilot fallback) or a `copilot:` model is chosen. */
  home: string
  copilotToken?: string
}

export function createHermesAcpProfile(
  config: HermesAcpDriverConfig
): AcpAgentProfile {
  const copilotToken = config.copilotToken
  const envConfig = {
    home: config.home,
    ...(copilotToken ? { copilotToken } : {}),
    ...(config.model ? { model: config.model } : {}),
  }
  // Bare model ids mean Copilot only while Hermes runs on Noop's Copilot login;
  // settled when the process is spawned (before any model is sent).
  let routesToCopilot = false
  return {
    descriptor: HERMES_DRIVER_DESCRIPTOR,
    label: 'Hermes',
    args: hermesAcpArgs(config.binary),
    spawnEnvironment: async (workspaceKey) => {
      routesToCopilot = await hermesRoutesToCopilot(envConfig)
      return hermesSpawnEnvironment(envConfig, workspaceKey)
    },
    normalizeModelId: (modelRef) => normalizeHermesModelId(modelRef, routesToCopilot),
    bestEffortModelSwitch: true,
    // Plan turns run in `default` so Hermes asks before every edit.
    sessionMode: ({ collaborationModeRef, availableModeIds }) =>
      collaborationModeRef !== 'plan' && availableModeIds.includes('accept_edits')
        ? 'accept_edits'
        : 'default',
    classifyTool: classifyHermesToolName,
  }
}

export function normalizeHermesModelId(
  modelRef: string | undefined,
  defaultToCopilot: boolean
): string | null {
  if (!modelRef?.trim()) return null
  const cleaned = stripHermesPrefix(modelRef)
  if (isExplicitHermesProviderRef(modelRef)) return cleaned
  if (cleaned.startsWith('github-copilot/')) {
    return `copilot:${cleaned.slice('github-copilot/'.length)}`
  }
  if (cleaned.startsWith('copilot/')) {
    return `copilot:${cleaned.slice('copilot/'.length)}`
  }
  if (cleaned.includes(':')) return cleaned
  if (defaultToCopilot && !cleaned.includes('/')) {
    return `copilot:${cleaned}`
  }
  return cleaned
}

/** Hermes tool names and title prefixes; anything unmatched falls through to the ACP kind. */
function classifyHermesToolName(
  name: string,
  title: string | undefined
): string | undefined {
  if (name.startsWith('mcp__')) return name
  const lowerTitle = (title ?? '').toLowerCase()
  if (name === 'execute_code' || lowerTitle.startsWith('python:')) {
    return 'execute_code'
  }
  if (
    name === 'terminal' ||
    name === 'process' ||
    lowerTitle.startsWith('terminal:') ||
    lowerTitle.startsWith('process ')
  ) {
    return 'bash'
  }
  if (name === 'todo' || lowerTitle === 'todo' || lowerTitle.startsWith('todo (')) {
    return 'todowrite'
  }
  if (name === 'clarify') return 'AskUserQuestion'
  if (name === 'delegate_task' || lowerTitle.startsWith('delegate')) {
    return 'delegate_task'
  }
  if (name === 'skill_view' || lowerTitle.startsWith('skill view')) {
    return 'skill_view'
  }
  if (name === 'skills_list' || lowerTitle.startsWith('skills list')) {
    return 'skills_list'
  }
  if (name === 'skill_manage' || lowerTitle.startsWith('skill ')) {
    return 'skill_manage'
  }
  if (name === 'memory' || lowerTitle.startsWith('memory ')) {
    return 'memory'
  }
  if (name === 'session_search' || lowerTitle.startsWith('session search:')) {
    return 'session_search'
  }
  if (name === 'read_file' || lowerTitle.startsWith('read:')) {
    return 'read_file'
  }
  if (name === 'search_files' || lowerTitle.startsWith('search:')) {
    return 'search_files'
  }
  if (name === 'write_file' || lowerTitle.startsWith('write:')) {
    return 'write_file'
  }
  if (name === 'patch' || lowerTitle.startsWith('patch ')) {
    return 'patch'
  }
  if (name === 'web_search' || lowerTitle.startsWith('web search:')) {
    return 'web_search'
  }
  if (name === 'web_extract' || lowerTitle.startsWith('extract:')) {
    return 'webfetch'
  }
  if (name.startsWith('browser_') || lowerTitle.startsWith('navigate:')) {
    return name || 'browser_navigate'
  }
  if (name === 'image_generate' || lowerTitle.startsWith('generate image')) {
    return 'image_generate'
  }
  if (name === 'vision_analyze' || lowerTitle.startsWith('analyze image')) {
    return 'vision_analyze'
  }
  return undefined
}
