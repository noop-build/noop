import {
  parseCodexAccountKind,
  type CodexAccountKind,
} from '@noop-build/agent-runtime-contracts'

export type CodexAccountLane = {
  accountRef: string
  home: string
  quotaFile?: string
  kind: CodexAccountKind
  env?: Record<string, string>
  configOverrides?: string[]
}

const ACCOUNT_REF = /^[a-z0-9][a-z0-9-]{7,80}$/
// OPENAI_API_KEY for BYOK lanes; ai-memory's MCP bearer and Noop's copy of its skills while memory is on.
const LANE_ENV_KEYS = new Set(['OPENAI_API_KEY', 'AI_MEMORY_AUTH_TOKEN', 'NOOP_AI_MEMORY_SKILLS_ROOT'])

export function parseCodexAccountLanes(
  value: string | undefined
): CodexAccountLane[] {
  if (!value?.trim()) return []
  let parsed: unknown
  try {
    parsed = JSON.parse(value)
  } catch {
    throw new Error('NOOP_CODEX_ACCOUNTS must be valid JSON.')
  }
  if (!Array.isArray(parsed) || parsed.length === 0) {
    throw new Error('NOOP_CODEX_ACCOUNTS is invalid.')
  }
  const lanes: CodexAccountLane[] = []
  for (const account of parsed) {
    if (
      !account ||
      typeof account !== 'object' ||
      !('accountRef' in account) ||
      typeof account.accountRef !== 'string' ||
      !ACCOUNT_REF.test(account.accountRef) ||
      !('home' in account) ||
      typeof account.home !== 'string' ||
      !account.home.trim()
    ) {
      throw new Error('NOOP_CODEX_ACCOUNTS is invalid.')
    }
    const lane: CodexAccountLane = {
      accountRef: account.accountRef,
      home: account.home,
      kind: parseCodexAccountKind(
        'kind' in account ? account.kind : undefined
      ),
    }
    if ('quotaFile' in account && typeof account.quotaFile === 'string' && account.quotaFile) {
      lane.quotaFile = account.quotaFile
    }
    if ('configOverrides' in account && Array.isArray(account.configOverrides)) {
      lane.configOverrides = account.configOverrides.filter(
        (item: unknown): item is string => typeof item === 'string'
      )
    }
    if ('env' in account && account.env && typeof account.env === 'object') {
      const env = Object.fromEntries(
        Object.entries(account.env as Record<string, unknown>).flatMap(
          ([name, item]) =>
            LANE_ENV_KEYS.has(name) && typeof item === 'string' && item
              ? [[name, item]]
              : []
        )
      )
      if (Object.keys(env).length > 0) lane.env = env
    }
    lanes.push(lane)
  }
  return lanes
}
