import type { HostMcpErrorCode } from '../core/mcp-servers/errors'

/**
 * How `mcpServers` IPC results cross: a HostMcpError comes back as a value,
 * since Electron keeps only the message of an error thrown in main.
 */
export type HostMcpIpcResult<T> = { ok: true; value: T } | { ok: false; code: HostMcpErrorCode; message: string }

/**
 * The HostMcpError code of an error from `window.noopDesktop.mcpServers`, or
 * null. Reads `code`, else the `mcp_…:` prefix of the message (the context
 * bridge may drop custom error properties).
 */
export function hostMcpErrorCode(error: unknown): HostMcpErrorCode | null {
  if (typeof error === 'object' && error !== null) {
    const code = (error as { code?: unknown }).code
    if (typeof code === 'string' && code.startsWith('mcp_')) return code as HostMcpErrorCode
  }
  const message = error instanceof Error ? error.message : String(error)
  return (/\b(mcp_[a-z_]+):/.exec(message)?.[1] as HostMcpErrorCode | undefined) ?? null
}
