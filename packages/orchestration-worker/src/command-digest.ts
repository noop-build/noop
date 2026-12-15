import crypto from 'node:crypto'

const TRANSPORT_ONLY_COMMAND_KEYS = new Set(['commandId', 'commandSequence'])

export type RuntimeCommandDigestInput = {
  requiredCapability?: string
  deadline?: string
  command: unknown
  [key: string]: unknown
}

export function canonicalRuntimeCommandPayloadDigest(
  input: RuntimeCommandDigestInput
): string {
  const canonical = canonicalizeRuntimeCommandDigestValue(input)
  return sha256(canonical)
}

export function canonicalizeRuntimeCommandDigestValue(value: unknown): string {
  return JSON.stringify(canonicalizeJson(value, true))
}

export function canonicalRuntimeJsonDigest(value: unknown): string {
  return sha256(JSON.stringify(canonicalizeJson(value, false)))
}

function canonicalizeJson(
  value: unknown,
  omitTransportCommandKeys: boolean
): unknown {
  if (value === null) return null
  if (typeof value === 'string' || typeof value === 'boolean') return value
  if (typeof value === 'number') {
    if (!Number.isFinite(value)) {
      throw new Error('Runtime command payload digest value must be JSON-compatible.')
    }
    return value
  }
  if (Array.isArray(value)) {
    return value.map((child) =>
      canonicalizeJson(child, omitTransportCommandKeys)
    )
  }
  if (typeof value === 'object') {
    const record = value as Record<string, unknown>
    const canonical: Record<string, unknown> = {}
    for (const key of Object.keys(record).sort()) {
      if (omitTransportCommandKeys && TRANSPORT_ONLY_COMMAND_KEYS.has(key)) continue
      const child = record[key]
      if (child === undefined) {
        throw new Error(
          'Runtime command payload digest value must be JSON-compatible.'
        )
      }
      canonical[key] = canonicalizeJson(child, omitTransportCommandKeys)
    }
    return canonical
  }
  throw new Error('Runtime command payload digest value must be JSON-compatible.')
}

function sha256(value: string) {
  return `sha256:${crypto.createHash('sha256').update(value).digest('hex')}`
}
