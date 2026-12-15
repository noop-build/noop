import { flag } from './feature-flags'
import { randomBytes } from 'node:crypto'
import { existsSync } from 'node:fs'
import {
  chmod,
  mkdir,
  readFile,
  readdir,
  rename,
  unlink,
  writeFile,
} from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'
import { DatabaseSync } from 'node:sqlite'
import type { DesktopLocalAgentId } from '../shared/local-agents'
import {
  buildDeterministicFilteredRecap,
  type FilteredRecapTurn,
  type RecapSourceKind,
  type ThreadRecapRecord,
  type ThreadRecapSnapshot,
} from '../shared/thread-recap-model'
import { readDesktopOpenCodeCopilotCredential } from './opencode-copilot-credential'

export type ThreadRecapSyncRequest = {
  threadId: string
  milestoneKey: string
  totalTurnCount: number
  completedTurnCount: number
  nativeTitle: string | null
  goalObjective: string | null
  turns: FilteredRecapTurn[]
  agentId?: DesktopLocalAgentId | null
  workspaceRoot?: string | null
  force?: boolean
}

type PersistedRecapFile = {
  version: 1
  recaps: Record<string, ThreadRecapRecord>
}

type NativeBindingLookup = {
  nativeSessionId: string
  driverId: string
}

const DEFAULT_NOOP_CLOUD_RECAP_ORIGIN = 'https://api.noop.build'
const RECAP_SYSTEM_PROMPT = [
  'You summarize coding agent conversations for a compact Canvas tree card.',
  'Input contains ONLY user prompts and final assistant replies with all tool calls stripped.',
  'Return strict JSON with two string keys:',
  '- "title": concise task title (<= 6 words in English or <= 14 chars in Chinese).',
  '- "recap": 2 to 3 dense, high-signal clauses/sentences (~50-130 chars in Chinese or ~22-50 words in English, matching the user\'s language) stating the concrete goal, key changes/findings, and current state. No markdown headers, no bullet symbols, no filler.',
].join('\n')

export class DesktopThreadRecapService {
  readonly #stateFile: string
  readonly #stateDirectory: string
  readonly #openCodeHome: string
  readonly #claudeDriversRoot: string
  readonly #getProductBffUrl: () => string | null
  readonly #onChange: (snapshot: ThreadRecapSnapshot) => void
  readonly #fetch: typeof fetch
  readonly #maxConcurrency: number

  #recaps: Record<string, ThreadRecapRecord> = {}
  #queue = new Map<string, ThreadRecapSyncRequest>()
  #generating = new Set<string>()
  #activeWorkers = 0
  #bindingCache: {
    loadedAt: number
    byThreadId: Map<string, NativeBindingLookup>
  } | null = null
  #disposed = false

  constructor(options: {
    stateDirectory: string
    openCodeHome: string
    claudeDriversRoot: string
    getProductBffUrl: () => string | null
    onChange: (snapshot: ThreadRecapSnapshot) => void
    fetch?: typeof fetch
    maxConcurrency?: number
  }) {
    this.#stateDirectory = options.stateDirectory
    this.#stateFile = path.join(options.stateDirectory, 'thread-recaps.v1.json')
    this.#openCodeHome = options.openCodeHome
    this.#claudeDriversRoot = options.claudeDriversRoot
    this.#getProductBffUrl = options.getProductBffUrl
    this.#onChange = options.onChange
    this.#fetch = options.fetch ?? globalThis.fetch
    this.#maxConcurrency = Math.max(1, options.maxConcurrency ?? 3)
  }

  async initialize(): Promise<ThreadRecapSnapshot> {
    try {
      const raw = await readFile(this.#stateFile, 'utf8')
      const parsed = JSON.parse(raw) as PersistedRecapFile
      if (parsed && parsed.version === 1 && isRecord(parsed.recaps)) {
        this.#recaps = parsed.recaps
      }
    } catch {
      // Fresh state
    }
    return this.snapshot()
  }

  dispose() {
    this.#disposed = true
    this.#queue.clear()
  }

  snapshot(): ThreadRecapSnapshot {
    return {
      recaps: structuredClone(this.#recaps),
      generatingThreadIds: [...this.#generating],
    }
  }

  /**
   * Non-blocking concurrent scheduler:
   * Enqueues any thread whose Fibonacci milestone (`prompt:1`, `turn:1`, `turn:2`, `turn:3`, `turn:5`, `turn:8`...)
   * has advanced beyond its persisted `milestoneKey`, and processes up to `maxConcurrency` threads in parallel.
   */
  syncThreads(requests: readonly ThreadRecapSyncRequest[]): ThreadRecapSnapshot {
    if (this.#disposed) return this.snapshot()

    let enqueuedAny = false
    for (const req of requests) {
      if (!req.threadId || !req.milestoneKey || req.turns.length === 0) {
        continue
      }
      const existing = this.#recaps[req.threadId]
      if (
        !req.force &&
        existing &&
        existing.milestoneKey === req.milestoneKey
      ) {
        continue
      }
      // If no record exists yet, seed an instant deterministic filtered digest
      // so the Canvas card has rich tool-free text at 0ms while the async AI recap runs!
      if (!existing) {
        const instant = buildDeterministicFilteredRecap({
          threadId: req.threadId,
          nativeTitle: req.nativeTitle,
          goalObjective: req.goalObjective,
          totalTurnCount: req.totalTurnCount,
          completedTurnCount: req.completedTurnCount,
          turns: req.turns,
        })
        this.#recaps[req.threadId] = {
          threadId: req.threadId,
          title: instant.title,
          recap: instant.recap,
          milestoneKey: 'seed:0',
          turnCount: req.totalTurnCount,
          completedTurnCount: req.completedTurnCount,
          source: 'filtered-digest',
          model: null,
          updatedAt: new Date().toISOString(),
        }
        enqueuedAny = true
      }

      const queued = this.#queue.get(req.threadId)
      if (!queued || queued.milestoneKey !== req.milestoneKey || req.force) {
        this.#queue.set(req.threadId, req)
        enqueuedAny = true
      }
    }

    if (enqueuedAny) {
      this.#pumpQueue()
      this.#emit()
    }
    return this.snapshot()
  }

  #pumpQueue() {
    while (
      !this.#disposed &&
      this.#activeWorkers < this.#maxConcurrency &&
      this.#queue.size > 0
    ) {
      const nextEntry = [...this.#queue.entries()].find(
        ([threadId]) => !this.#generating.has(threadId)
      )
      if (!nextEntry) break
      const [threadId, request] = nextEntry
      this.#queue.delete(threadId)
      this.#generating.add(threadId)
      this.#activeWorkers += 1
      this.#emit()

      void this.#runSingleRecap(request).finally(() => {
        this.#generating.delete(threadId)
        this.#activeWorkers = Math.max(0, this.#activeWorkers - 1)
        this.#emit()
        if (this.#queue.size > 0) {
          this.#pumpQueue()
        }
      })
    }
  }

  async #runSingleRecap(req: ThreadRecapSyncRequest) {
    try {
      const resolved = await this.#resolveRecap(req)
      if (this.#disposed) return

      this.#recaps[req.threadId] = {
        threadId: req.threadId,
        title: resolved.title,
        recap: resolved.recap,
        milestoneKey: req.milestoneKey,
        turnCount: req.totalTurnCount,
        completedTurnCount: req.completedTurnCount,
        source: resolved.source,
        model: resolved.model,
        updatedAt: new Date().toISOString(),
      }
      await this.#persist()
    } catch {
      // Keep deterministic digest on unexpected error
    }
  }

  async #resolveRecap(req: ThreadRecapSyncRequest): Promise<{
    title: string
    recap: string
    source: RecapSourceKind
    model: string | null
  }> {
    const fallback = buildDeterministicFilteredRecap({
      threadId: req.threadId,
      nativeTitle: req.nativeTitle,
      goalObjective: req.goalObjective,
      totalTurnCount: req.totalTurnCount,
      completedTurnCount: req.completedTurnCount,
      turns: req.turns,
    })

    // 1. Unified Native SDK Extraction (Claude Code JSONL `summary`/`compact_summary`, OpenCode SQLite `summary.body`, Codex `title`)
    const sdkResult = await this.#tryExtractNativeSdkRecap(req)
    const authoritativeTitle = sdkResult.title || req.nativeTitle || fallback.title
    if (sdkResult.recap && sdkResult.recap.length >= 24) {
      return {
        title: authoritativeTitle,
        recap: sdkResult.recap,
        source: 'native-sdk',
        model: sdkResult.model,
      }
    }

    // 2. Noop Cloud Free Recap Relay (`sub2api` / DeepSeek / ultra-cheap model) + Local Free Copilot Fallback
    const llmResult = (await flag('recap.model', true)) ? await this.#callFreeRecapModel(req) : null
    if (llmResult) {
      return {
        title: req.nativeTitle || sdkResult.title || llmResult.title || fallback.title,
        recap: llmResult.recap,
        source: llmResult.source,
        model: llmResult.model,
      }
    }

    // 3. Deterministic Tool-Call-Free Filtered Digest (offline / air-gapped fallback)
    return {
      title: authoritativeTitle,
      recap: fallback.recap,
      source: 'filtered-digest',
      model: null,
    }
  }

  async #tryExtractNativeSdkRecap(req: ThreadRecapSyncRequest): Promise<{
    title: string | null
    recap: string | null
    model: string | null
  }> {
    const binding = this.#lookupNativeSessionBinding(req.threadId)
    const nativeSessionId = binding?.nativeSessionId ?? null
    const driver = binding?.driverId ?? req.agentId ?? null

    if (!nativeSessionId) {
      return { title: req.nativeTitle, recap: null, model: null }
    }

    if (driver === 'claude' || req.agentId === 'claude') {
      const claudeSummary = await this.#readClaudeNativeSummary(nativeSessionId)
      if (claudeSummary.title || claudeSummary.recap) {
        return {
          title: claudeSummary.title ?? req.nativeTitle,
          recap: claudeSummary.recap,
          model: 'claude-sdk-recap',
        }
      }
    }

    if (driver === 'opencode' || req.agentId === 'opencode') {
      const openCodeSummary = this.#readOpenCodeNativeSummary(nativeSessionId)
      if (openCodeSummary.title || openCodeSummary.recap) {
        return {
          title: openCodeSummary.title ?? req.nativeTitle,
          recap: openCodeSummary.recap,
          model: 'opencode-sdk-summary',
        }
      }
    }

    return { title: req.nativeTitle, recap: null, model: null }
  }

  /**
   * The durable native session binding of a thread (orchestration-worker
   * state), for the `noop-orch` main-agent guard. A thread missing from the
   * cache is read again, since its binding may have just been recorded.
   */
  nativeSessionBinding(threadId: string): NativeBindingLookup | null {
    return (
      this.#lookupNativeSessionBinding(threadId) ??
      this.#lookupNativeSessionBinding(threadId, { reload: true })
    )
  }

  #lookupNativeSessionBinding(
    threadId: string,
    options: { reload?: boolean } = {}
  ): NativeBindingLookup | null {
    const now = Date.now()
    if (options.reload || !this.#bindingCache || now - this.#bindingCache.loadedAt > 2_000) {
      const map = new Map<string, NativeBindingLookup>()
      const dbPath = path.join(
        this.#stateDirectory,
        'orchestration-worker.sqlite'
      )
      if (existsSync(dbPath)) {
        let db: DatabaseSync | null = null
        try {
          db = new DatabaseSync(dbPath, { readOnly: true })
          const row = db
            .prepare(
              'SELECT state_json FROM runtime_state WHERE singleton = 1'
            )
            .get() as { state_json?: string } | undefined
          if (row?.state_json) {
            // The orchestration worker stores bindings keyed by session id.
            const parsed = JSON.parse(row.state_json) as {
              sessionBindings?: Record<
                string,
                {
                  sessionId?: unknown
                  nativeSessionId?: unknown
                  driverId?: unknown
                }
              >
            }
            for (const entry of Object.values(parsed.sessionBindings ?? {})) {
              if (
                typeof entry.sessionId === 'string' &&
                typeof entry.nativeSessionId === 'string'
              ) {
                map.set(entry.sessionId, {
                  nativeSessionId: entry.nativeSessionId,
                  driverId:
                    typeof entry.driverId === 'string' ? entry.driverId : '',
                })
              }
            }
          }
        } catch {
          // Ignore transient SQLite busy/missing errors
        } finally {
          try {
            db?.close()
          } catch {
            // ignore
          }
        }
      }
      this.#bindingCache = { loadedAt: now, byThreadId: map }
    }
    return this.#bindingCache.byThreadId.get(threadId) ?? null
  }

  async #readClaudeNativeSummary(nativeSessionId: string): Promise<{
    title: string | null
    recap: string | null
  }> {
    const candidateProjectsDirs = [
      path.join(os.homedir(), '.claude', 'projects'),
    ]
    try {
      const driverEntries = await readdir(this.#claudeDriversRoot, {
        withFileTypes: true,
      })
      for (const entry of driverEntries) {
        if (entry.isDirectory()) {
          candidateProjectsDirs.push(
            path.join(
              this.#claudeDriversRoot,
              entry.name,
              'home',
              '.claude',
              'projects'
            )
          )
        }
      }
    } catch {
      // Optional isolated claude driver homes
    }

    const targetFileName = `${nativeSessionId}.jsonl`
    for (const projectsDir of candidateProjectsDirs) {
      let subdirs
      try {
        subdirs = await readdir(projectsDir, { withFileTypes: true })
      } catch {
        continue
      }
      for (const sub of subdirs) {
        if (!sub.isDirectory()) continue
        const jsonlPath = path.join(projectsDir, sub.name, targetFileName)
        if (!existsSync(jsonlPath)) continue
        try {
          const text = await readFile(jsonlPath, 'utf8')
          let title: string | null = null
          let recap: string | null = null
          for (const line of text.split(/\r?\n/)) {
            if (!line.trim()) continue
            try {
              const rec = JSON.parse(line) as Record<string, unknown>
              if (
                rec.type === 'custom-title' &&
                typeof rec.customTitle === 'string' &&
                rec.customTitle.trim()
              ) {
                title = rec.customTitle.trim()
              } else if (
                rec.type === 'ai-title' &&
                typeof rec.aiTitle === 'string' &&
                rec.aiTitle.trim() &&
                !title
              ) {
                title = rec.aiTitle.trim()
              } else if (
                rec.type === 'summary' &&
                typeof rec.summary === 'string' &&
                rec.summary.trim()
              ) {
                recap = rec.summary.trim()
              } else if (
                rec.type === 'system' &&
                rec.subtype === 'compact_boundary' &&
                typeof rec.compact_summary === 'string' &&
                rec.compact_summary.trim()
              ) {
                recap = rec.compact_summary.trim().slice(0, 340)
              }
            } catch {
              // skip malformed line
            }
          }
          return { title, recap }
        } catch {
          continue
        }
      }
    }
    return { title: null, recap: null }
  }

  #readOpenCodeNativeSummary(nativeSessionId: string): {
    title: string | null
    recap: string | null
  } {
    const dbCandidates = [
      path.join(
        this.#openCodeHome,
        'data',
        'opencode',
        'opencode.db'
      ),
      path.join(os.homedir(), '.local', 'share', 'opencode', 'opencode.db'),
    ]
    for (const dbPath of dbCandidates) {
      if (!existsSync(dbPath)) continue
      let db: DatabaseSync | null = null
      try {
        db = new DatabaseSync(dbPath, { readOnly: true })
        const row = db
          .prepare(
            `SELECT
               json_extract(data, '$.summary.title') AS summary_title,
               json_extract(data, '$.summary.body') AS summary_body
             FROM message
             WHERE session_id = ?
               AND (
                 json_extract(data, '$.summary.body') IS NOT NULL
                 OR json_extract(data, '$.summary.title') IS NOT NULL
               )
             ORDER BY rowid DESC
             LIMIT 1`
          )
          .get(nativeSessionId) as
          | { summary_title?: string | null; summary_body?: string | null }
          | undefined
        const title = row?.summary_title?.trim() || null
        const recap = row?.summary_body?.trim() || null
        if (title || recap) {
          return { title, recap }
        }
      } catch {
        // Ignore schema or lock differences
      } finally {
        try {
          db?.close()
        } catch {
          // ignore
        }
      }
    }
    return { title: null, recap: null }
  }

  async #callFreeRecapModel(req: ThreadRecapSyncRequest): Promise<{
    title: string
    recap: string
    source: RecapSourceKind
    model: string
  } | null> {
    const turnsPayload = req.turns.map((t) => ({
      ...(t.user ? { user: t.user } : {}),
      ...(t.assistant ? { assistant: t.assistant } : {}),
    }))
    const transcriptText = req.turns
      .map((t) => {
        const parts: string[] = []
        if (t.user) parts.push(`User #${t.turnNumber}: ${t.user}`)
        if (t.assistant) parts.push(`Assistant #${t.turnNumber}: ${t.assistant}`)
        return parts.join('\n')
      })
      .filter(Boolean)
      .join('\n\n')
      .slice(0, 10_000)

    if (!transcriptText) return null

    // 2a. Explicit DeepSeek / Custom Cheap OpenAI-Compatible Endpoint (if configured in env)
    const customBaseUrl =
      process.env.NOOP_RECAP_API_BASE_URL?.trim() ||
      (process.env.DEEPSEEK_API_KEY?.trim()
        ? 'https://api.deepseek.com/v1'
        : '')
    const customApiKey =
      process.env.NOOP_RECAP_API_KEY?.trim() ||
      process.env.DEEPSEEK_API_KEY?.trim() ||
      ''
    if (customBaseUrl && customApiKey) {
      const customModel =
        process.env.NOOP_RECAP_MODEL_ID?.trim() || 'deepseek-chat'
      const direct = await this.#requestOpenAiCompatibleRecap({
        endpointUrl: `${customBaseUrl.replace(/\/$/, '')}/chat/completions`,
        headers: {
          authorization: `Bearer ${customApiKey}`,
          'content-type': 'application/json',
        },
        model: customModel,
        transcriptText,
      })
      if (direct) {
        return { ...direct, source: 'noop-cloud', model: customModel }
      }
    }

    // 2b. Noop Cloud Free Recap Endpoint (`POST ${bffOrigin}/api/v1/thread-recap` — 100% unbilled for users)
    const configuredBff = this.#getProductBffUrl()?.trim() || null
    const bffCandidates = [
      ...(configuredBff ? [configuredBff] : []),
      ...(configuredBff !== DEFAULT_NOOP_CLOUD_RECAP_ORIGIN
        ? [DEFAULT_NOOP_CLOUD_RECAP_ORIGIN]
        : []),
    ]

    for (const origin of bffCandidates) {
      try {
        const response = await this.#fetch(
          `${origin.replace(/\/$/, '')}/api/v1/thread-recap`,
          {
            method: 'POST',
            headers: {
              'content-type': 'application/json',
              'x-noop-client': 'noop-desktop',
            },
            body: JSON.stringify({
              threadId: req.threadId,
              turns: turnsPayload,
            }),
            signal: AbortSignal.timeout(12_000),
          }
        )
        if (response.ok) {
          const data = (await response.json()) as {
            title?: unknown
            recap?: unknown
            model?: unknown
          }
          if (typeof data.recap === 'string' && data.recap.trim()) {
            return {
              title: typeof data.title === 'string' ? data.title.trim() : '',
              recap: data.recap.trim(),
              source: 'noop-cloud',
              model:
                typeof data.model === 'string' ? data.model : 'noop-sub2api',
            }
          }
        } else {
          await response.body?.cancel().catch(() => undefined)
        }
      } catch {
        // Try next candidate
      }
    }

    // 2d. Local Free Copilot Included Model (`gpt-4o-mini`, 0x multiplier = $0 cost) when BFF is offline in Local Mode
    const copilotCred = await readDesktopOpenCodeCopilotCredential(
      this.#openCodeHome
    ).catch(() => ({ state: 'missing' as const }))
    if (copilotCred.state === 'connected') {
      const copilotRecap = await this.#requestOpenAiCompatibleRecap({
        endpointUrl: 'https://api.githubcopilot.com/chat/completions',
        headers: {
          authorization: `Bearer ${copilotCred.token}`,
          'content-type': 'application/json',
          'copilot-integration-id': 'vscode-chat',
          'editor-version': 'vscode/1.99.0',
        },
        model: 'gpt-4o-mini',
        transcriptText,
      })
      if (copilotRecap) {
        return {
          ...copilotRecap,
          source: 'copilot-free',
          model: 'gpt-4o-mini',
        }
      }
    }

    return null
  }

  async #requestOpenAiCompatibleRecap(input: {
    endpointUrl: string
    headers: Record<string, string>
    model: string
    transcriptText: string
  }): Promise<{ title: string; recap: string } | null> {
    try {
      const res = await this.#fetch(input.endpointUrl, {
        method: 'POST',
        headers: input.headers,
        body: JSON.stringify({
          model: input.model,
          temperature: 0.2,
          max_tokens: 180,
          messages: [
            { role: 'system', content: RECAP_SYSTEM_PROMPT },
            { role: 'user', content: input.transcriptText },
          ],
        }),
        signal: AbortSignal.timeout(12_000),
      })
      if (!res.ok) {
        await res.body?.cancel().catch(() => undefined)
        return null
      }
      const payload = (await res.json()) as {
        choices?: Array<{ message?: { content?: unknown } }>
      }
      const rawContent = payload.choices?.[0]?.message?.content
      if (typeof rawContent !== 'string' || !rawContent.trim()) return null
      return parseRecapModelOutput(rawContent)
    } catch {
      return null
    }
  }

  #emit() {
    if (this.#disposed) return
    this.#onChange(this.snapshot())
  }

  async #persist() {
    await mkdir(path.dirname(this.#stateFile), {
      recursive: true,
      mode: 0o700,
    })
    const tmpPath = `${this.#stateFile}.${randomBytes(6).toString('hex')}.tmp`
    const payload: PersistedRecapFile = {
      version: 1,
      recaps: this.#recaps,
    }
    try {
      await writeFile(tmpPath, `${JSON.stringify(payload, null, 2)}\n`, {
        encoding: 'utf8',
        mode: 0o600,
      })
      await chmod(tmpPath, 0o600)
      await rename(tmpPath, this.#stateFile)
    } finally {
      await unlink(tmpPath).catch(() => undefined)
    }
  }
}

export function parseRecapModelOutput(
  rawText: string
): { title: string; recap: string } | null {
  const cleaned = rawText
    .trim()
    .replace(/^```(?:json)?\s*/i, '')
    .replace(/\s*```$/, '')
    .trim()
  if (!cleaned) return null
  const start = cleaned.indexOf('{')
  const end = cleaned.lastIndexOf('}')
  if (start >= 0 && end > start) {
    try {
      const parsed = JSON.parse(cleaned.slice(start, end + 1)) as {
        title?: unknown
        recap?: unknown
      }
      const title =
        typeof parsed.title === 'string' ? parsed.title.trim().slice(0, 80) : ''
      const recap =
        typeof parsed.recap === 'string'
          ? parsed.recap.trim().slice(0, 360)
          : ''
      if (recap) return { title, recap }
    } catch {
      // Fall through to plain-text sanitization
    }
  }
  return {
    title: '',
    recap: cleaned.replace(/\s+/g, ' ').slice(0, 320),
  }
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}
