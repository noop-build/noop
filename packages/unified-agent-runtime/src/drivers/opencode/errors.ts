export type OpenCodeDriverErrorCode =
  | 'binary_not_executable'
  | 'binary_digest_mismatch'
  | 'driver_closed'
  | 'driver_process_exited'
  | 'driver_protocol_error'
  | 'driver_request_timeout'
  | 'credential_unavailable'
  | 'session_not_found'

export class OpenCodeDriverError extends Error {
  constructor(
    readonly code: OpenCodeDriverErrorCode,
    message: string,
    options?: ErrorOptions
  ) {
    super(message, options)
    this.name = 'OpenCodeDriverError'
  }
}
