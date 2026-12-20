import { useRef } from 'react'
import {
  useUnifiedAgentChat,
  type AgentApproval,
  type AgentItem,
  type AgentProtocolEvent,
  type AgentThread,
  type AgentToolCall,
  type AgentTurn,
  type AgentUsage,
  type AgentUserInput,
  type AgentWarning,
  type ComposerSkill,
  type HarnessModelChoice,
} from '@noop-build/unified-chat-ui'
import type {
  DesktopClaudeAuthStatus,
  DesktopCodexAuthStatus,
} from '../../shared/desktop-api'
import {
  createDesktopAgentProtocolClient,
  createDesktopCloudAgentProtocolClient,
  type DesktopAgentProtocolClient,
} from '../agent-protocol-client'

export type {
  AgentApproval,
  AgentItem,
  AgentProtocolEvent,
  AgentThread,
  AgentToolCall,
  AgentTurn,
  AgentUsage,
  AgentUserInput,
  AgentWarning,
}

const CLOUD_CODEX_ACCOUNTS: DesktopCodexAuthStatus['accounts'] = [
  {
    accountRef: 'noop-cloud-hosted',
    kind: 'noop',
    email: null,
    planType: 'cloud',
    status: 'connected',
    isLocal: false,
    accessTokenExpiresAt: null,
    isDefault: true,
    models: [
      {
        id: 'codex/noop/openai/gpt-5.6-luna',
        model: 'codex/noop/openai/gpt-5.6-luna',
        displayName: 'GPT-5.6 Luna (Cloud)',
        isDefault: true,
      },
      {
        id: 'openai/gpt-5.4',
        model: 'openai/gpt-5.4',
        displayName: 'GPT-5.4 (Cloud BYOK)',
        isDefault: false,
      },
    ],
  },
]

const NO_AGENT_MODELS: Partial<Record<string, readonly HarnessModelChoice[]>> = {}

export function useAgentWorkspace(
  projectId: string | null,
  modelsByAgent: Partial<Record<string, string>>,
  accounts: DesktopCodexAuthStatus['accounts'],
  claudeAccounts: DesktopClaudeAuthStatus['accounts'],
  agentModels: Partial<Record<string, readonly HarnessModelChoice[]>>,
  testModelCap: 'luna' | null = null,
  mode: 'local' | 'cloud' = 'local',
  /** Chats listed under a project other than their own projectId (useUnifiedAgentChat threadProjectIds). */
  threadProjectIds?: Readonly<Record<string, string>>,
  skills?: readonly ComposerSkill[]
) {
  const localClientRef = useRef<DesktopAgentProtocolClient | null>(null)
  localClientRef.current ??= createDesktopAgentProtocolClient()

  const cloudClientRef = useRef<DesktopAgentProtocolClient | null>(null)
  cloudClientRef.current ??= createDesktopCloudAgentProtocolClient()

  const activeClient =
    mode === 'cloud' ? cloudClientRef.current : localClientRef.current

  const chat = useUnifiedAgentChat({
    client: activeClient,
    projectId,
    modelsByAgent:
      mode === 'cloud'
        ? {
            codex:
              modelsByAgent['cloud-codex'] ?? 'codex/noop/openai/gpt-5.6-luna',
          }
        : modelsByAgent,
    // Desktop chats start from a bot (desktop:bots-start-chat), never from the hook.
    accountRef: null,
    codexAccounts: mode === 'cloud' ? CLOUD_CODEX_ACCOUNTS : accounts,
    claudeAccounts: mode === 'cloud' ? [] : claudeAccounts,
    agentModels: mode === 'cloud' ? NO_AGENT_MODELS : agentModels,
    testModelCap: mode === 'cloud' ? null : testModelCap,
    skills: mode === 'local' ? skills : undefined,
    storageKey:
      mode === 'cloud'
        ? 'noop.desktop.cloud.selected-thread.v1'
        : 'noop.desktop.selected-thread.v1',
    ...(mode === 'local' && threadProjectIds ? { threadProjectIds } : {}),
  })
  // The team strip above the composer reads and answers member threads' requests on the same connection.
  return { ...chat, client: activeClient }
}
