export type ClaudeDriverErrorCode =
  | 'binary_digest_mismatch'
  | 'binary_not_executable'
  | 'driver_closed'
  | 'driver_process_exited'
  | 'driver_protocol_error'
  | 'driver_request_timeout'
  | 'session_not_found'

export class ClaudeDriverError extends Error {
  constructor(
    readonly code: ClaudeDriverErrorCode,
    message: string,
    options?: ErrorOptions
  ) {
    super(message, options)
    this.name = 'ClaudeDriverError'
  }
}
