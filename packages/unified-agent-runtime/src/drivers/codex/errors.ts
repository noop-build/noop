export type CodexDriverErrorCode =
  | 'binary_digest_mismatch'
  | 'binary_not_executable'
  | 'driver_closed'
  | 'driver_process_exited'
  | 'driver_protocol_error'
  | 'driver_queue_overloaded'
  | 'driver_request_timeout'

export class CodexDriverError extends Error {
  constructor(
    readonly code: CodexDriverErrorCode,
    message: string
  ) {
    super(message)
    this.name = 'CodexDriverError'
  }
}
