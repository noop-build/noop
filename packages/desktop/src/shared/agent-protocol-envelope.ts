const jsonrpc = '2.0' as const

export function isAgentProtocolClientEnvelope(
  value: unknown
): value is {
  jsonrpc: typeof jsonrpc
  id?: string | number
  method: string
  params?: unknown
} {
  if (typeof value !== 'object' || value === null || Array.isArray(value)) {
    return false
  }
  if (!('jsonrpc' in value) || value.jsonrpc !== jsonrpc) return false
  if (!('method' in value) || typeof value.method !== 'string') return false
  if (
    'id' in value &&
    typeof value.id !== 'string' &&
    !Number.isSafeInteger(value.id)
  ) {
    return false
  }
  return true
}
