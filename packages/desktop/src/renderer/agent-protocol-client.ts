import type { AgentProtocolResponse } from '@noop-build/agent-protocol/envelope'
import {
  createUnifiedAgentProtocolClient,
  UnifiedAgentProtocolError,
  type UnifiedAgentProtocolClient,
} from '@noop-build/unified-chat-ui/transport'

export { UnifiedAgentProtocolError as DesktopAgentProtocolError }
export type DesktopAgentProtocolClient = UnifiedAgentProtocolClient

export function createDesktopAgentProtocolClient(): DesktopAgentProtocolClient {
  return createUnifiedAgentProtocolClient({
    clientInfo: {
      name: 'noop_desktop',
      title: 'Noop Desktop',
      version: '0.1.0',
    },
    transport: {
      checkAvailability: () => window.noopDesktop.agentProtocol.availability(),
      restart: () => window.noopDesktop.agentProtocol.restart(),
      send: (payload) => window.noopDesktop.agentProtocol.send(payload),
      subscribe: (params, onNotification, onError, onEnded) =>
        window.noopDesktop.agentProtocol.subscribe(
          params,
          onNotification,
          onError,
          onEnded
        ),
    },
  })
}

export function createDesktopCloudAgentProtocolClient(): DesktopAgentProtocolClient {
  return createUnifiedAgentProtocolClient({
    clientInfo: {
      name: 'noop_desktop',
      title: 'Noop Desktop Cloud',
      version: '0.1.0',
    },
    transport: {
      checkAvailability: () =>
        window.noopDesktop.cloudAgentProtocol.availability(),
      restart: () => window.noopDesktop.cloudAgentProtocol.restart(),
      send: (payload) => window.noopDesktop.cloudAgentProtocol.send(payload),
      subscribe: (params, onNotification, onError) =>
        window.noopDesktop.cloudAgentProtocol.subscribe(
          params,
          onNotification,
          onError
        ),
    },
  })
}

export function asAgentProtocolResponse(value: unknown) {
  return value as AgentProtocolResponse
}
