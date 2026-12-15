export type ClaudeAccountLane =
  | { accountRef: string; home: string; apiKey: string }
  | { accountRef: string; home: string; oauthToken: string }
  | { accountRef: string; home: string; localCli: true }

const ACCOUNT_REF = /^[a-z0-9][a-z0-9-]{2,80}$/

export function parseClaudeAccountLanes(
  value: string | undefined
): ClaudeAccountLane[] {
  if (!value?.trim()) return []
  let parsed: unknown
  try {
    parsed = JSON.parse(value)
  } catch {
    throw new Error('NOOP_CLAUDE_ACCOUNTS must be valid JSON.')
  }
  if (!Array.isArray(parsed) || parsed.length === 0) {
    throw new Error('NOOP_CLAUDE_ACCOUNTS is invalid.')
  }
  const lanes: ClaudeAccountLane[] = []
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
      throw new Error('NOOP_CLAUDE_ACCOUNTS is invalid.')
    }
    if ('localCli' in account && account.localCli === true) {
      lanes.push({
        accountRef: account.accountRef,
        home: account.home,
        localCli: true,
      })
    } else if ('apiKey' in account) {
      if (typeof account.apiKey !== 'string' || !account.apiKey.trim()) {
        throw new Error('NOOP_CLAUDE_ACCOUNTS is invalid.')
      }
      lanes.push({
        accountRef: account.accountRef,
        home: account.home,
        apiKey: account.apiKey,
      })
    } else if ('oauthToken' in account) {
      if (typeof account.oauthToken !== 'string' || !account.oauthToken.trim()) {
        throw new Error('NOOP_CLAUDE_ACCOUNTS is invalid.')
      }
      lanes.push({
        accountRef: account.accountRef,
        home: account.home,
        oauthToken: account.oauthToken,
      })
    } else {
      throw new Error('NOOP_CLAUDE_ACCOUNTS is invalid.')
    }
  }
  return lanes
}
