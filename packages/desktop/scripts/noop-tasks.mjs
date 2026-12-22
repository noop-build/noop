#!/usr/bin/env node
// Read-only overview of recent bot tasks in a Noop home (usually a dev test
// profile under ~/.noop-profiles/). Reads the state files on disk; never writes
// to the profile and never opens the live ai-memory database.
//
//   NOOP_HOME=~/.noop-profiles/<profile> node packages/desktop/scripts/noop-tasks.mjs [--limit N] [--bot ID] [--json] [--memory]

import { copyFileSync, existsSync, mkdtempSync, readFileSync, readdirSync, rmSync } from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { DatabaseSync } from 'node:sqlite'
import { parseArgs } from 'node:util'

const USAGE = `Usage: NOOP_HOME=<profile> node packages/desktop/scripts/noop-tasks.mjs [options]

Options:
  --limit N    Show the N most recently updated bot threads (default 20)
  --bot ID     Only threads of this bot
  --json       Print JSON instead of tables
  --memory     Include ai-memory session counts even when memory is off in the profile
  -h, --help   Show this help`

const { values: args } = parseArgs({
  options: {
    limit: { type: 'string', default: '20' },
    bot: { type: 'string' },
    json: { type: 'boolean', default: false },
    memory: { type: 'boolean', default: false },
    help: { type: 'boolean', short: 'h', default: false },
  },
})
if (args.help) {
  console.log(USAGE)
  process.exit(0)
}
const home = process.env.NOOP_HOME
if (!home) {
  console.error(`NOOP_HOME is required.\n\n${USAGE}`)
  process.exit(1)
}
if (path.resolve(home) === path.join(os.homedir(), '.noop')) {
  console.error('Refusing to read the real ~/.noop; point NOOP_HOME at a test profile.')
  process.exit(1)
}
const limit = Number.parseInt(args.limit, 10)
if (!Number.isInteger(limit) || limit <= 0) {
  console.error('--limit must be a positive integer')
  process.exit(1)
}

const stateDir = path.join(home, 'runtime/local-desktop/state')
const readJson = (file, fallback) => (existsSync(file) ? JSON.parse(readFileSync(file, 'utf8')) : fallback)

// The App Server projection, opened read-only: threads with their current turns.
function readThreads(file) {
  if (!existsSync(file)) return []
  const db = new DatabaseSync(file, { readOnly: true })
  try {
    const turns = db.prepare('SELECT json FROM turns WHERE thread_id = ? ORDER BY position')
    return db.prepare('SELECT thread_id, json FROM threads ORDER BY rowid').all().map((row) => {
      const { thread } = JSON.parse(row.json)
      if (thread.turns) thread.turns.data = turns.all(row.thread_id).map((turn) => JSON.parse(turn.json))
      return thread
    })
  } finally {
    db.close()
  }
}

const threads = readThreads(path.join(stateDir, 'app-server-projection.sqlite'))
const threadBots = readJson(path.join(stateDir, 'thread-bots.json'), {})
const teams = readJson(path.join(stateDir, 'teams.json'), { teams: [] }).teams
const recaps = readJson(path.join(stateDir, 'thread-recaps.v1.json'), { recaps: {} }).recaps
const appearance = readJson(path.join(home, 'config/desktop-appearance.json'), {})

const botsDir = path.join(home, 'bots')
const bots = new Map()
for (const id of existsSync(botsDir) ? readdirSync(botsDir) : []) {
  const bot = readJson(path.join(botsDir, id, 'bot.json'), null)
  if (bot) bots.set(id, bot)
}

const teamByLeader = new Map(teams.map((team) => [team.leaderThreadId, team]))

function firstUserPrompt(thread) {
  for (const turn of thread.turns?.data ?? []) {
    for (const item of turn.items ?? []) {
      if (item.type !== 'userMessage') continue
      const text = (item.content ?? [])
        .filter((part) => part.type === 'text')
        .map((part) => part.text)
        .join(' ')
      if (text) return text
    }
  }
  return thread.preview ?? ''
}

const tasks = threads
  .filter((thread) => threadBots[thread.threadId])
  .map((thread) => {
    const botId = threadBots[thread.threadId]
    const bot = bots.get(botId)
    const turns = thread.turns?.data ?? []
    const team = teamByLeader.get(thread.threadId)
    return {
      threadId: thread.threadId,
      botId,
      harness: bot?.harness ?? null,
      accountRef: thread.accountRef ?? bot?.accountRef ?? null,
      modelRef: thread.modelRef ?? bot?.modelRef ?? null,
      createdAt: thread.createdAt,
      updatedAt: thread.updatedAt,
      state: thread.status?.state ?? null,
      turnStatuses: turns.map((turn) => turn.status),
      team: team ? { teamId: team.teamId, ended: Boolean(team.endedAt) } : null,
      title: recaps[thread.threadId]?.title ?? thread.title ?? null,
      prompt: firstUserPrompt(thread),
    }
  })
  .filter((task) => !args.bot || task.botId === args.bot)
  .sort((a, b) => b.updatedAt.localeCompare(a.updatedAt))

function summarize(key) {
  const groups = new Map()
  for (const task of tasks) {
    const name = task[key] ?? '(unknown)'
    const group = groups.get(name) ?? { [key]: name, threads: 0, turns: 0, completed: 0, failed: 0, interrupted: 0, other: 0, lastUpdatedAt: '' }
    group.threads += 1
    for (const status of task.turnStatuses) {
      group.turns += 1
      if (status === 'completed' || status === 'failed' || status === 'interrupted') group[status] += 1
      else group.other += 1
    }
    if (task.updatedAt > group.lastUpdatedAt) group.lastUpdatedAt = task.updatedAt
    groups.set(name, group)
  }
  return [...groups.values()].sort((a, b) => b.threads - a.threads)
}

// ai-memory: copy the DB files to a temp dir and query the copy, so the live
// database (possibly being written by the ai-memory server) is never opened.
async function memorySessionsByBot() {
  const dbDir = path.join(os.homedir(), 'Library/Application Support/ai-memory/db')
  const files = existsSync(dbDir) ? readdirSync(dbDir).filter((name) => name.startsWith('memory.sqlite')) : []
  if (!files.includes('memory.sqlite')) return { error: `no memory.sqlite in ${dbDir}` }
  const tmp = mkdtempSync(path.join(os.tmpdir(), 'noop-tasks-aimem-'))
  try {
    for (const name of files) copyFileSync(path.join(dbDir, name), path.join(tmp, name))
    const { DatabaseSync } = await import('node:sqlite')
    const db = new DatabaseSync(path.join(tmp, 'memory.sqlite'))
    const rows = db
      .prepare(
        `SELECT w.name AS workspace, COUNT(s.id) AS sessions, MAX(s.started_at) AS lastStartedAt
           FROM workspaces w LEFT JOIN sessions s ON s.workspace_id = w.id
          WHERE w.name LIKE 'bot-%'
          GROUP BY w.name`,
      )
      .all()
    db.close()
    const byBot = {}
    for (const botId of new Set([...bots.keys(), ...tasks.map((task) => task.botId)])) {
      const row = rows.find((r) => r.workspace === `bot-${botId}`)
      byBot[botId] = row
        ? { sessions: row.sessions, lastStartedAt: row.lastStartedAt ? new Date(Number(row.lastStartedAt) / 1000).toISOString() : null }
        : { sessions: 0, lastStartedAt: null }
    }
    return { byBot }
  } finally {
    rmSync(tmp, { recursive: true, force: true })
  }
}

const memory = appearance.memoryEnabled || args.memory ? await memorySessionsByBot() : null
const shown = tasks.slice(0, limit)

if (args.json) {
  console.log(
    JSON.stringify(
      {
        noopHome: home,
        memoryEnabled: Boolean(appearance.memoryEnabled),
        totalBotThreads: tasks.length,
        tasks: shown,
        byBot: summarize('botId'),
        byHarness: summarize('harness'),
        memory,
      },
      null,
      2,
    ),
  )
  process.exit(0)
}

const localTime = (iso) => {
  if (!iso) return ''
  const d = new Date(iso)
  const pad = (n) => String(n).padStart(2, '0')
  return `${pad(d.getMonth() + 1)}-${pad(d.getDate())} ${pad(d.getHours())}:${pad(d.getMinutes())}`
}
const oneLine = (text, max) => {
  const flat = text.replace(/\s+/g, ' ').trim()
  return flat.length > max ? `${flat.slice(0, max - 1)}…` : flat
}
const turnSummary = (statuses) => {
  if (statuses.length === 0) return '-'
  const counts = {}
  for (const s of statuses) counts[s] = (counts[s] ?? 0) + 1
  const short = { completed: 'ok', failed: 'fail', interrupted: 'int' }
  return `${statuses.length}: ${Object.entries(counts).map(([s, n]) => `${n} ${short[s] ?? s}`).join(', ')}`
}

function printTable(rows, columns) {
  const widths = columns.map((col) => Math.max(col.length, ...rows.map((row) => String(row[col] ?? '').length)))
  const line = (cells) => cells.map((cell, i) => String(cell ?? '').padEnd(widths[i])).join('  ').trimEnd()
  console.log(line(columns))
  console.log(line(widths.map((w) => '-'.repeat(w))))
  for (const row of rows) console.log(line(columns.map((col) => row[col])))
}

console.log(`NOOP_HOME ${home}`)
console.log(`${tasks.length} bot thread(s)${args.bot ? ` for bot ${args.bot}` : ''}, showing ${shown.length}; memory ${appearance.memoryEnabled ? 'on' : 'off'}\n`)

printTable(
  shown.map((task) => ({
    updated: localTime(task.updatedAt),
    created: localTime(task.createdAt),
    bot: task.botId,
    harness: task.harness ?? '?',
    account: task.accountRef ?? '',
    state: task.state ?? '',
    turns: turnSummary(task.turnStatuses),
    team: task.team ? (task.team.ended ? 'led(ended)' : 'led') : '',
    thread: task.threadId.replace(/^thread_/, '').slice(0, 8),
    prompt: oneLine(task.prompt || task.title || '', 70),
  })),
  ['updated', 'created', 'bot', 'harness', 'account', 'state', 'turns', 'team', 'thread', 'prompt'],
)

const summaryRow = (group) => ({ ...group, lastUpdated: localTime(group.lastUpdatedAt) })
const summaryColumns = ['threads', 'turns', 'completed', 'failed', 'interrupted', 'other', 'lastUpdated']

console.log('\nBy bot')
printTable(
  summarize('botId').map((group) => ({
    ...summaryRow(group),
    harness: bots.get(group.botId)?.harness ?? '?',
    model: bots.get(group.botId)?.modelRef ?? '',
    memSessions: memory?.byBot?.[group.botId]?.sessions ?? '',
  })),
  ['botId', 'harness', 'model', ...summaryColumns, ...(memory?.byBot ? ['memSessions'] : [])],
)

console.log('\nBy harness')
printTable(summarize('harness').map(summaryRow), ['harness', ...summaryColumns])

if (memory?.error) console.log(`\nai-memory: ${memory.error}`)
