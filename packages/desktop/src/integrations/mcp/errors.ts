export type HostMcpErrorCode =
  | 'mcp_server_name_taken'
  | 'mcp_server_gone'
  | 'mcp_server_invalid'
  | 'mcp_server_name_invalid'
  | 'mcp_secret_missing'
  | 'mcp_secure_storage_unavailable'
  | 'mcp_shared_process_http'
  | 'mcp_not_movable'
  | 'mcp_discovery_stale'
  | 'mcp_move_unsupported_file'
  | 'mcp_move_file_changed'
  | 'mcp_move_splice_mismatch'
  | 'mcp_sign_in_not_url'
  | 'mcp_sign_in_failed'

/** An error the UI can tell apart by `code`; the message is for logs. */
export class HostMcpError extends Error {
  constructor(
    readonly code: HostMcpErrorCode,
    message: string = code
  ) {
    super(message)
    this.name = 'HostMcpError'
  }
}
