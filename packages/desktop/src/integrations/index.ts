// Browser-safe contract for the renderer, preload, shared types and the daemon protocol.
// Types only, plus runtime helpers from files with no node imports.
export type { DiscoveredMcpBlocker, DiscoveredMcpServerRow, MoveResult } from './mcp/discovery'
export type { HostMcpErrorCode } from './mcp/errors'
export type { McpPasteCandidate, McpPasteRefusal, McpPasteResult } from './mcp/paste-parser'
export type { HostMcpChangedEvent, HostMcpMoveAllResult, HostMcpServerProblem } from './mcp/service'
export type { HostMcpServerInput, HostMcpServerPatch, HostMcpServerView } from './mcp/store'
export type { HostMcpCredentials, HostMcpOAuthState, HostMcpServer, HostMcpWorkspaces } from './mcp/types'
export { hostMcpWorkspaceKey, isHostMcpServerOnForWorkspace } from './mcp/types'
export type { HostMcpIpcResult } from './mcp/ipc-result'
export { hostMcpErrorCode } from './mcp/ipc-result'
export type { LinkWalletStatus } from './link/status'
