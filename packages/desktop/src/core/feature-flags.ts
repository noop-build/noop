import { OpenFeature } from '@openfeature/server-sdk';
import { OFREPProvider } from '@openfeature/ofrep-provider';

import { readFileSync } from 'node:fs'
import { homedir } from 'node:os'
import { join } from 'node:path'

// Only managed installations opt in. No credentials ship in the app or pass to child agents.
function settings(): { endpoint?: string; apiKey?: string } {
  try {
    const value = JSON.parse(readFileSync(join(homedir(), '.config/vertile-flags/noop-desktop.json'), 'utf8'))
    if (typeof value.endpoint === 'string' && typeof value.apiKey === 'string') return value
  } catch {
    // Standalone installations have no managed configuration.
  }
  return {}
}
const { endpoint, apiKey } = settings()
const client = OpenFeature.getClient('vertile');
if (endpoint && apiKey) {
  OpenFeature.setProvider('vertile', new OFREPProvider({
    baseUrl: endpoint,
    headers: [['Authorization', 'Bearer ' + apiKey]],
    timeoutMs: 500,
  }));
}

// These switches are global within one product and environment. Never cache per-user rules here.
const cache = new Map<string, { value: boolean; until: number }>();
export async function flag(key: string, fallback: boolean): Promise<boolean> {
  if (!endpoint || !apiKey) return fallback;
  const last = cache.get(key);
  if (last && last.until > Date.now()) return last.value;
  const result = await client.getBooleanDetails(key, fallback, { targetingKey: 'service' });
  const value = result.errorCode ? last?.value ?? fallback : result.value;
  cache.set(key, { value, until: Date.now() + 5000 });
  return value;
}
