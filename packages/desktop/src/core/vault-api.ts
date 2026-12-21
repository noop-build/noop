import type { VaultAgent, VaultApiCall, VaultItem } from '../shared/vault'

export function validateVaultApiCall({ method, path, body }: VaultApiCall) {
  if (method !== 'GET' && method !== 'POST') throw new Error('Use GET or POST.')
  if (typeof path !== 'string' || !path.startsWith('/') || path.startsWith('//') ||
      /[\\#\s\x00-\x1f]/.test(path) || path.length > 2048) {
    throw new Error('Use an API path starting with a single slash, such as /v1/models.')
  }
  if (body !== undefined) {
    if (method !== 'POST' || typeof body !== 'string' || body.length > 8192) {
      throw new Error('Only POST accepts a JSON body of up to 8192 characters.')
    }
    try {
      // Send exactly what the user approves, including IDs beyond JS integer precision.
      JSON.parse(body)
    } catch {
      throw new Error('Provide a valid JSON body.')
    }
  }
}

/** Only Desktop main builds authenticated requests. The caller can supply a path, never a host or headers. */
export async function requestVaultApi(
  item: Extract<VaultItem, { kind: 'env' }>,
  secret: string,
  request: VaultApiCall,
  approval: 'approved-on-save' | { agent: VaultAgent; confirm(message: string, detail: string): Promise<void> },
) {
  if (!item.origin || !item.auth) throw new Error('The user must set an API origin for this secret in Settings → Vault.')
  validateVaultApiCall(request)
  const { method, path, body } = request
  const url = new URL(path, item.origin)
  if (url.protocol !== 'https:' || url.origin !== item.origin) throw new Error('This key is restricted to its saved API origin.')
  if (approval !== 'approved-on-save') {
    await approval.confirm(`Allow ${approval.agent.label} to use ${item.label} on ${url.origin}?`,
      'Always allow covers future GET and POST requests to any path on this origin. Revoke access in Settings → Vault. ' +
      'The service receives the key and the agent sees the result. Calls may change data or incur charges.' +
      `\n\n${method} ${url.href}${body ? '\n' + body : ''}`)
  }

  // Never propagate network or parser errors. They may include credentials or response excerpts.
  try {
    const headers = new Headers({ Accept: 'application/json' })
    if (item.auth === 'bearer') headers.set('Authorization', 'Bearer ' + secret)
    else headers.set('X-API-Key', secret)
    if (url.origin === 'https://api.anthropic.com') headers.set('anthropic-version', '2026-10-21')
    if (body) headers.set('Content-Type', 'application/json')
    const response = await fetch(url, {
      method, headers, body, redirect: 'error', credentials: 'omit', signal: AbortSignal.timeout(30_000),
    })
    const { status } = response
    if (!response.ok || !response.body) {
      await response.body?.cancel()
      return { status }
    }
    // Bound the decoded response before it reaches the daemon or model.
    const reader = response.body.getReader()
    const chunks: Uint8Array[] = []
    let size = 0
    for (;;) {
      const { done, value } = await reader.read()
      if (done) break
      size += value.length
      if (size > 256 * 1024) {
        await reader.cancel()
        return { status, withheld: 'Response exceeds 256 KiB.' }
      }
      chunks.push(value)
    }
    const data = JSON.parse(Buffer.concat(chunks).toString('utf8'))
    // Inspect decoded JSON, including object keys and unicode escapes, before crossing IPC.
    const serialized = JSON.stringify(data)
    if ([JSON.stringify(secret).slice(1, -1), encodeURIComponent(secret), Buffer.from(secret).toString('base64')]
      .some(value => serialized.includes(value))) {
      return { status, withheld: 'Response contained the API key.' }
    }
    return { status, data }
  } catch {
    if (approval === 'approved-on-save') {
      throw new Error('Key saved. No API result was available. The service may have processed the request. Do not repeat it.')
    }
    throw new Error('Vault API request failed or the service did not return valid JSON. No response was shared.')
  }
}
