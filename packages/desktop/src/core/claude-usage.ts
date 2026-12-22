import { execFile } from 'node:child_process'
import { existsSync } from 'node:fs'
import { readFile } from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'
import { DatabaseSync } from 'node:sqlite'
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
function recentUsage(state: string, botIds: Record<string, string>, now: number): ClaudeUsage['recent'] {
  const since = now - 24 * 60 * 60 * 1000
  const byBot = new Map<string | null, BotUsage>()
  let totalTokens = 0
  const file = path.join(state, 'app-server-projection.sqlite')
  if (existsSync(file)) {
    const db = new DatabaseSync(file, { readOnly: true })
    try {
      const rows = db.prepare(`
        SELECT events.thread_id AS threadId, events.json AS json FROM events
        JOIN threads ON threads.thread_id = events.thread_id
        WHERE events.type = 'usage.updated' AND events.occurred_at >= ?
          AND json_extract(threads.json, '$.thread.accountRef') = ?
      `).iterate(new Date(since).toISOString(), `claude:${LOCAL_CLAUDE_CLI_ACCOUNT_REF}`)
      for (const row of rows) {
        const { threadId, json } = row as { threadId: string; json: string }
        const { event } = JSON.parse(json) as AgentProtocolEvent
        if (event.type !== 'usage.updated') continue
        const botId = botIds[threadId] ?? null
        const { last } = event.usage
        const entry = byBot.get(botId) ?? { botId, totalTokens: 0, cachedInputTokens: 0, outputTokens: 0 }
        entry.totalTokens += last.totalTokens
        entry.cachedInputTokens += last.cachedInputTokens
        entry.outputTokens += last.outputTokens
        byBot.set(botId, entry)
        totalTokens += last.totalTokens
      }
    } finally {
      db.close()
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
  return { ...limits, recent: recentUsage(home.runtime.localDesktop.state, botIds, Date.now()) }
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
