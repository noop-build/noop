import { execFile } from 'node:child_process'
import { readFile } from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'
import { promisify } from 'node:util'
import type { AgentProtocolEvent } from '@noop-build/agent-runtime-contracts' with { 'resolution-mode': 'import' }
import type { NoopHome } from './noop-home'
import { LOCAL_CLAUDE_CLI_ACCOUNT_REF } from './claude-account-manager'

type Window = { usedPercent: number; resetsAt: string }
type BotUsage = { botId: string | null; totalTokens: number; cachedInputTokens: number; outputTokens: number }
export type ClaudeUsage = {
  subscriptionType: string | null
  planTier: string | null
  fetchedAt: string | null
  refreshFailed: boolean
  fiveHour: Window | null
  weekly: Window | null
  recent: { since: string; totalTokens: number; bots: BotUsage[] }
}

type LocalLogin = {
  loggedIn: boolean
  authMethod: string
  email?: string
  subscriptionType?: string
  planTier?: string
}

type CachedWindow = { utilization: number; resets_at: string }
type ClaudeConfig = {
  oauthAccount?: { accountUuid: string; emailAddress: string }
  cachedUsageUtilization?: {
    accountUuid: string
    fetchedAtMs: number
    utilization: { five_hour?: CachedWindow; seven_day?: CachedWindow }
  }
}

async function readJson<T>(file: string): Promise<T | null> {
  try {
    return JSON.parse(await readFile(file, 'utf8'))
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') return null
    throw new Error(`Could not read ${path.basename(file)}`)
  }
}

function windowUsage(value: CachedWindow | undefined, now: number): Window | null {
  if (!value || !Number.isFinite(value.utilization) || !(Date.parse(value.resets_at) > now)) return null
  return { usedPercent: value.utilization, resetsAt: new Date(value.resets_at).toISOString() }
}

// Count a Claude result once. usage.total already includes previous turns on resumed threads.
async function recentUsage(state: string, botIds: Record<string, string>, now: number): Promise<ClaudeUsage['recent']> {
  type Thread = { thread: { accountRef: string; threadId: string }; events: AgentProtocolEvent[] }
  const projection = await readJson<{ threads: Thread[] }>(path.join(state, 'app-server-projection.json'))
  const since = now - 24 * 60 * 60 * 1000
  const byBot = new Map<string | null, BotUsage>()
  let totalTokens = 0
  for (const { thread, events } of projection?.threads ?? []) {
    if (thread.accountRef !== `claude:${LOCAL_CLAUDE_CLI_ACCOUNT_REF}`) continue
    const botId = botIds[thread.threadId] ?? null
    for (const { event, occurredAt } of events) {
      if (event.type !== 'usage.updated' || Date.parse(occurredAt) < since) continue
      const { last } = event.usage
      const row = byBot.get(botId) ?? { botId, totalTokens: 0, cachedInputTokens: 0, outputTokens: 0 }
      row.totalTokens += last.totalTokens
      row.cachedInputTokens += last.cachedInputTokens
      row.outputTokens += last.outputTokens
      byBot.set(botId, row)
      totalTokens += last.totalTokens
    }
  }
  return { since: new Date(since).toISOString(), totalTokens, bots: [...byBot.values()].sort((a, b) => b.totalTokens - a.totalTokens) }
}

const run = promisify(execFile)

/** Claude owns the login and refresh. Read its structured snapshot instead of parsing localized terminal text. */
export async function readClaudeUsage(
  home: NoopHome,
  botIds: Record<string, string>,
  binary?: string,
  expectedEmail?: string
): Promise<ClaudeUsage> {
  const limits = await readClaudeLimits(binary, expectedEmail)
  return { ...limits, recent: await recentUsage(home.runtime.localDesktop.state, botIds, Date.now()) }
}

/** A bot can check the local reset time without reading other chats' usage. */
export async function readClaudeLimits(
  binary = process.env.NOOP_DESKTOP_CLAUDE_BINARY || 'claude',
  expectedEmail?: string
): Promise<Omit<ClaudeUsage, 'recent'>> {
  const { stdout } = await run(binary, ['auth', 'status', '--json'], { timeout: 8000 })
  const login: LocalLogin = JSON.parse(stdout)
  if (expectedEmail && login.email !== expectedEmail) throw new Error('Local Claude login changed. Refresh accounts.')
  const subscribed = login.loggedIn && login.authMethod === 'claude.ai'
  let refreshFailed = false
  if (subscribed) {
    try {
      const result = await run(binary, [
        '--setting-sources', '', '--strict-mcp-config', '--no-session-persistence',
        '--print', '--output-format', 'json', '/usage',
      ], { timeout: 15000 })
      const response = JSON.parse(result.stdout)
      refreshFailed = response.local_command !== 'usage' || response.is_error || response.num_turns !== 0
    } catch {
      refreshFailed = true
    }
  }
  const file = path.join(process.env.CLAUDE_CONFIG_DIR || os.homedir(), '.claude.json')
  const config = subscribed ? await readJson<ClaudeConfig>(file) : null
  const account = config?.oauthAccount
  const cache = config?.cachedUsageUtilization
  const matched = account?.accountUuid && login.email && account.emailAddress === login.email &&
    cache?.accountUuid === account.accountUuid && Number.isFinite(cache.fetchedAtMs) ? cache : null
  const now = Date.now()
  return {
    subscriptionType: login.subscriptionType ?? null,
    planTier: login.planTier ?? null,
    fetchedAt: matched ? new Date(matched.fetchedAtMs).toISOString() : null,
    refreshFailed,
    fiveHour: windowUsage(matched?.utilization?.five_hour, now),
    weekly: windowUsage(matched?.utilization?.seven_day, now),
  }
}
