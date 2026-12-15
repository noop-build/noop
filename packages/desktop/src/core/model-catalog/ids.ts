/**
 * Canonical model ids: `${harness}/${provider}/${model}`. Harness and provider
 * never contain '/', the native model id may (OpenCode `sub2api/gpt-6-luna`).
 */
export function canonicalModelId(harness: string, provider: string, model: string): string {
  for (const [name, value] of [
    ['harness', harness],
    ['provider', provider],
  ] as const) {
    if (!value || value.includes('/')) {
      throw new Error(`Invalid ${name} for a canonical model id: ${JSON.stringify(value)}`)
    }
  }
  if (!model) throw new Error('A canonical model id needs a model.')
  return `${harness}/${provider}/${model}`
}

export function parseCanonicalModelId(
  id: string
): { harness: string; provider: string; model: string } | null {
  const first = id.indexOf('/')
  const second = first < 0 ? -1 : id.indexOf('/', first + 1)
  if (first <= 0 || second <= first + 1 || second === id.length - 1) return null
  return {
    harness: id.slice(0, first),
    provider: id.slice(first + 1, second),
    model: id.slice(second + 1),
  }
}
