import { AgentProtocolError } from './error.js'

export const DEFAULT_JSONL_LIMITS = {
  maxFrameBytes: 1024 * 1024,
  maxDepth: 64,
  maxBatchItems: 128,
} as const

export type JsonlLimits = typeof DEFAULT_JSONL_LIMITS

export function decodeJsonlFrames(
  input: string | Buffer,
  limits: JsonlLimits = DEFAULT_JSONL_LIMITS
): unknown[] {
  const text = Buffer.isBuffer(input) ? input.toString('utf8') : input
  if (text.length === 0) return []
  const lines = text.split('\n')
  const frames = lines.at(-1) === '' ? lines.slice(0, -1) : lines

  return frames
    .filter((line) => line.length > 0)
    .map((line) => decodeOneFrame(line, limits))
}

export function encodeJsonlFrame(value: unknown): string {
  return `${JSON.stringify(value)}\n`
}

function decodeOneFrame(line: string, limits: JsonlLimits) {
  if (Buffer.byteLength(line, 'utf8') > limits.maxFrameBytes) {
    throw new AgentProtocolError(
      'message_too_large',
      `JSONL frame exceeds ${limits.maxFrameBytes} bytes.`
    )
  }

  let parsed: unknown
  try {
    parsed = JSON.parse(line)
  } catch {
    throw new AgentProtocolError('parse_error', 'JSONL frame is not valid JSON.')
  }

  if (jsonDepth(parsed) > limits.maxDepth) {
    throw new AgentProtocolError(
      'nesting_too_deep',
      `JSONL frame exceeds nesting depth ${limits.maxDepth}.`
    )
  }

  return parsed
}

function jsonDepth(value: unknown): number {
  if (typeof value !== 'object' || value === null) return 0
  if (Array.isArray(value)) {
    return 1 + Math.max(0, ...value.map((item) => jsonDepth(item)))
  }
  return (
    1 +
    Math.max(
      0,
      ...Object.values(value as Record<string, unknown>).map((item) =>
        jsonDepth(item)
      )
    )
  )
}
