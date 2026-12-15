import { spawn } from 'node:child_process'
import { createHash } from 'node:crypto'
import { copyFile, mkdtemp, rm, stat } from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'
import type { HarnessModelCapabilities } from '@noop-build/agent-runtime-contracts' with { 'resolution-mode': 'import' }
import { isBlockedModel } from '@noop-build/unified-agent-runtime/catalog'
import {
  COPILOT_ACP_ARGS,
  hermesAcpArgs,
} from '@noop-build/unified-agent-runtime/harness-environment'

/** One row of an agent CLI's own model list; `id` is the key the driver passes to the CLI. */
export type DesktopAgentCliModel = {
  id: string
  displayName: string
  isDefault: boolean
  /** Set only when the CLI's list exposes any (OpenCode verbose JSON, Pi RPC rows). */
  capabilities?: HarnessModelCapabilities
}

export type DesktopAgentCliModelsEntry = {
  models: DesktopAgentCliModel[]
  error: string | null
}

/**
 * Agents whose model picker is read from the CLI itself: a non-session list
 * command, or (Copilot, Hermes) an ACP session/new that is closed unprompted.
 */
export const CLI_MODEL_LIST_AGENT_IDS = [
  'opencode',
  'grok',
  'cursor',
  'pi',
  'copilot',
  'hermes',
] as const
export type CliModelListAgentId = (typeof CLI_MODEL_LIST_AGENT_IDS)[number]

export type AgentCliModelsReader = (input: {
  binaryPath: string
  env: NodeJS.ProcessEnv
  /** Working directory the driver runs the CLI in; defaults to the home directory. */
  cwd?: string
}) => Promise<DesktopAgentCliModel[]>

const LIST_TIMEOUT_MS = 30_000
const ACP_LIST_TIMEOUT_MS = 60_000

/**
 * Runs a CLI list command with the env its driver uses and returns stdout.
 * Resolves when the process exits 0, or as soon as `doneWhen(stdout)` holds
 * (then the process is stopped). Rejects on timeout or a non-zero exit.
 */
export function runCliListCommand(input: {
  binaryPath: string
  args: readonly string[]
  env: NodeJS.ProcessEnv
  cwd?: string
  stdin?: string
  doneWhen?: (stdout: string) => boolean
  timeoutMs?: number
}): Promise<string> {
  return new Promise((resolve, reject) => {
    const child = spawn(input.binaryPath, [...input.args], {
      env: input.env,
      cwd: input.cwd ?? os.homedir(),
      stdio: ['pipe', 'pipe', 'pipe'],
      windowsHide: true,
    })
    let stdout = ''
    let stderr = ''
    let settled = false
    const finish = (error: Error | null) => {
      if (settled) return
      settled = true
      clearTimeout(timer)
      child.stdin.end()
      if (child.exitCode === null) child.kill('SIGTERM')
      if (error) reject(error)
      else resolve(stdout)
    }
    const timer = setTimeout(
      () => finish(new Error('Timed out listing models from the agent CLI.')),
      input.timeoutMs ?? LIST_TIMEOUT_MS
    )
    child.stdout.on('data', (chunk: Buffer | string) => {
      stdout += String(chunk)
      if (input.doneWhen?.(stdout)) finish(null)
    })
    child.stderr.on('data', (chunk: Buffer | string) => {
      stderr += String(chunk)
    })
    child.stdin.on('error', () => undefined)
    child.once('error', (error) => finish(error))
    child.once('exit', (code) => {
      if (code === 0 && !input.doneWhen) {
        finish(null)
        return
      }
      const lastLine = stripTerminalCodes(stderr || stdout)
        .trim()
        .split('\n')
        .at(-1)
        ?.trim()
      finish(
        new Error(lastLine || `The agent CLI exited (${code ?? 'signal'}) before listing models.`)
      )
    })
    if (input.stdin) child.stdin.write(input.stdin)
  })
}

/**
 * `opencode models --verbose`: each model is a `provider/id` line followed by
 * its JSON metadata. OpenCode marks no default: the default is the `model` the
 * user's OpenCode config sets, when listed and not blocklisted. Otherwise an
 * "OpenCode default" row with an empty id leads, so no model is passed and
 * OpenCode picks its own.
 */
export function parseOpenCodeModels(
  stdout: string,
  configuredModel?: string | null
): DesktopAgentCliModel[] {
  const rows: Array<{ id: string; json: string[] }> = []
  for (const line of stripTerminalCodes(stdout).split('\n')) {
    if (/^[^\s{}"[\]]+\/[^\s{}"[\]]+$/.test(line.trim()) && !/^\s/.test(line)) {
      rows.push({ id: line.trim(), json: [] })
    } else {
      rows.at(-1)?.json.push(line)
    }
  }
  const configured = configuredModel?.trim()
  const defaultId =
    configured && !isBlockedModel(configured) && rows.some((row) => row.id === configured)
      ? configured
      : null
  const models = rows.map((row): DesktopAgentCliModel => {
    let meta: Record<string, unknown>
    try {
      meta = record(JSON.parse(row.json.join('\n')))
    } catch {
      meta = {}
    }
    const name = meta.name
    const capabilities = openCodeCapabilities(meta)
    return {
      id: row.id,
      displayName: typeof name === 'string' && name.trim() ? name.trim() : row.id,
      isDefault: row.id === defaultId,
      ...(capabilities ? { capabilities } : {}),
    }
  })
  if (models.length === 0 || defaultId) return models
  return [{ id: '', displayName: 'OpenCode default', isDefault: true }, ...models]
}

/**
 * Capabilities in an OpenCode model's JSON: the current shape
 * (`capabilities.{reasoning,attachment,toolcall,input.image}`, `limit`) or the
 * models.dev one (`reasoning`, `attachment`, `tool_call`, `modalities.input`).
 */
function openCodeCapabilities(meta: Record<string, unknown>): HarnessModelCapabilities | undefined {
  const caps = record(meta.capabilities)
  const limit = record(meta.limit)
  const input = caps.input
  const modalities = record(meta.modalities).input
  return compactCapabilities({
    reasoning: bool(caps.reasoning ?? meta.reasoning),
    images:
      typeof record(input).image === 'boolean'
        ? (record(input).image as boolean)
        : Array.isArray(modalities)
          ? modalities.includes('image')
          : bool(caps.attachment ?? meta.attachment),
    tools: bool(caps.toolcall ?? meta.tool_call),
    contextWindow: positive(limit.context),
    maxOutput: positive(limit.output),
  })
}

/** The `model` of `opencode debug config` (the config OpenCode resolved for the cwd), if set. */
export function parseOpenCodeConfiguredModel(stdout: string): string | null {
  try {
    const model = (JSON.parse(stdout) as { model?: unknown }).model
    return typeof model === 'string' && model.trim() ? model.trim() : null
  } catch {
    return null
  }
}

/** `grok models`: `  * grok-4.7 (default)` / `  - grok-4.6` rows under "Available models:". */
export function parseGrokModels(stdout: string): DesktopAgentCliModel[] {
  const text = stripTerminalCodes(stdout)
  const declaredDefault = /^Default model:\s*(\S+)/m.exec(text)?.[1]
  const models: DesktopAgentCliModel[] = []
  for (const line of text.split('\n')) {
    const match = /^\s+[*-]\s+(\S+)(\s+\(default\))?\s*$/.exec(line)
    if (!match) continue
    models.push({
      id: match[1]!,
      displayName: match[1]!,
      isDefault: Boolean(match[2]) || match[1] === declaredDefault,
    })
  }
  return withDefault(models)
}

/** `cursor-agent models`: `id - Display Name` rows; the default row ends in `(default)`. */
export function parseCursorModels(stdout: string): DesktopAgentCliModel[] {
  const text = stripTerminalCodes(stdout).replace(/[​-‍⁠﻿]/g, '')
  const models: DesktopAgentCliModel[] = []
  for (const line of text.split('\n')) {
    const match = /^(\S+) - (.+?)\s*$/.exec(line)
    if (!match) continue
    const marker = /\s*\((default|current)\)$/i.exec(match[2]!)
    models.push({
      id: match[1]!,
      displayName: marker ? match[2]!.slice(0, marker.index).trim() : match[2]!,
      isDefault: Boolean(marker),
    })
  }
  return withDefault(models)
}

const PI_MODELS_REQUEST = 'noop-models'
const PI_STATE_REQUEST = 'noop-state'

/**
 * Pi RPC (`pi --mode rpc --no-session`): `get_available_models` for the rows
 * (`provider/id`, the form the driver passes to `--model`) and `get_state` for
 * the model Pi runs with when none is passed, which becomes the default.
 */
export function parsePiRpcModels(stdout: string): DesktopAgentCliModel[] {
  const responses = new Map<string, Record<string, unknown>>()
  for (const line of stdout.split('\n')) {
    try {
      const message = JSON.parse(line) as Record<string, unknown>
      if (message.type === 'response' && typeof message.id === 'string') {
        if (message.success === false) {
          throw new Error(
            typeof message.error === 'string' ? message.error : 'Pi rejected the model list request.'
          )
        }
        responses.set(message.id, record(message.data))
      }
    } catch (error) {
      if (!(error instanceof SyntaxError)) throw error
    }
  }
  const rows = responses.get(PI_MODELS_REQUEST)?.models
  const current = record(responses.get(PI_STATE_REQUEST)?.model)
  const currentId =
    typeof current.provider === 'string' && typeof current.id === 'string'
      ? `${current.provider}/${current.id}`
      : null
  return withDefault(
    (Array.isArray(rows) ? rows : []).flatMap((raw) => {
      const row = record(raw)
      if (typeof row.provider !== 'string' || typeof row.id !== 'string') return []
      const id = `${row.provider}/${row.id}`
      const capabilities = compactCapabilities({
        reasoning: bool(row.reasoning),
        images: Array.isArray(row.input) ? row.input.includes('image') : undefined,
        contextWindow: positive(row.contextWindow),
        maxOutput: positive(row.maxTokens),
      })
      return [
        {
          id,
          displayName: typeof row.name === 'string' && row.name.trim() ? row.name.trim() : id,
          isDefault: id === currentId,
          ...(capabilities ? { capabilities } : {}),
        },
      ]
    })
  )
}

/**
 * The model select of an ACP `session/new` result: `configOptions` (category
 * or id `model`, groups flattened; `currentValue` is the default), else the
 * older `models.availableModels` / `currentModelId`. Ids are the values the
 * driver passes back to the agent.
 */
export function parseAcpSessionModels(result: unknown): DesktopAgentCliModel[] {
  const session = record(result)
  const configOptions = Array.isArray(session.configOptions) ? session.configOptions : []
  const select = configOptions
    .map(record)
    .find((option) => option.type === 'select' && (option.category === 'model' || option.id === 'model'))
  if (select && Array.isArray(select.options)) {
    const current = typeof select.currentValue === 'string' ? select.currentValue : null
    return withDefault(
      select.options.flatMap((raw) => {
        const entry = record(raw)
        const rows = Array.isArray(entry.options) ? entry.options.map(record) : [entry]
        return rows.flatMap((row) =>
          typeof row.value === 'string' && row.value
            ? [
                {
                  id: row.value,
                  displayName: typeof row.name === 'string' && row.name.trim() ? row.name.trim() : row.value,
                  isDefault: row.value === current,
                },
              ]
            : []
        )
      })
    )
  }
  const models = record(session.models)
  const current = typeof models.currentModelId === 'string' ? models.currentModelId : null
  return withDefault(
    (Array.isArray(models.availableModels) ? models.availableModels : []).flatMap((raw) => {
      const row = record(raw)
      return typeof row.modelId === 'string' && row.modelId
        ? [
            {
              id: row.modelId,
              displayName: typeof row.name === 'string' && row.name.trim() ? row.name.trim() : row.modelId,
              isDefault: row.modelId === current,
            },
          ]
        : []
    })
  )
}

/**
 * ACP `initialize` → `session/new` → `session/close` (when advertised), then
 * the process is stopped. No prompt is sent, so no model turn runs.
 */
export function readAcpSessionModels(input: {
  binaryPath: string
  args: readonly string[]
  env: NodeJS.ProcessEnv
  cwd: string
  timeoutMs?: number
}): Promise<DesktopAgentCliModel[]> {
  return new Promise((resolve, reject) => {
    const child = spawn(input.binaryPath, [...input.args], {
      env: input.env,
      cwd: input.cwd,
      stdio: ['pipe', 'pipe', 'pipe'],
      windowsHide: true,
    })
    let stdout = ''
    let stderr = ''
    let nextId = 1
    let settled = false
    const pending = new Map<number, (message: Record<string, unknown>) => void>()
    // Settles only once the process is gone, so callers can remove its state directory.
    // A process that never started (no pid) has nothing to wait for.
    const closed = new Promise<void>((done) => child.once('close', () => done()))
    const exited = () => (child.pid === undefined ? Promise.resolve() : closed)
    const finish = (error: Error | null, models?: DesktopAgentCliModel[]) => {
      if (settled) return
      settled = true
      clearTimeout(timer)
      child.stdin.end()
      if (child.exitCode === null && child.signalCode === null) child.kill('SIGTERM')
      const forceKill = setTimeout(() => child.kill('SIGKILL'), 5_000)
      void exited().then(() => {
        clearTimeout(forceKill)
        if (error) reject(error)
        else resolve(models ?? [])
      })
    }
    const timer = setTimeout(
      () => finish(new Error('Timed out listing models from the agent CLI.')),
      input.timeoutMs ?? ACP_LIST_TIMEOUT_MS
    )
    const request = (method: string, params: unknown) =>
      new Promise<Record<string, unknown>>((done) => {
        const id = nextId++
        pending.set(id, done)
        child.stdin.write(`${JSON.stringify({ jsonrpc: '2.0', id, method, params })}\n`)
      })
    child.stdout.on('data', (chunk: Buffer | string) => {
      stdout += String(chunk)
      let newline: number
      while ((newline = stdout.indexOf('\n')) >= 0) {
        const line = stdout.slice(0, newline).trim()
        stdout = stdout.slice(newline + 1)
        let message: Record<string, unknown>
        try {
          message = record(JSON.parse(line))
        } catch {
          continue
        }
        if (typeof message.id === 'number' && !('method' in message)) {
          pending.get(message.id)?.(message)
          pending.delete(message.id)
        }
      }
    })
    child.stderr.on('data', (chunk: Buffer | string) => {
      // Tail is right here: only the last stderr line is reported on exit.
      stderr = `${stderr}${String(chunk)}`.slice(-8 * 1024)
    })
    child.stdin.on('error', () => undefined)
    child.once('error', (error) => finish(error))
    child.once('exit', (code) => {
      const lastLine = stripTerminalCodes(stderr).trim().split('\n').at(-1)?.trim()
      finish(new Error(lastLine || `The agent CLI exited (${code ?? 'signal'}) before listing models.`))
    })
    void (async () => {
      const init = await request('initialize', {
        protocolVersion: 1,
        clientCapabilities: { fs: { readTextFile: false, writeTextFile: false }, terminal: false },
      })
      if (init.error) throw new Error(acpErrorMessage(init.error))
      const created = await request('session/new', { cwd: input.cwd, mcpServers: [] })
      if (created.error) throw new Error(acpErrorMessage(created.error))
      const models = parseAcpSessionModels(created.result)
      const sessionId = record(created.result).sessionId
      const canClose = 'close' in record(record(record(init.result).agentCapabilities).sessionCapabilities)
      if (canClose && typeof sessionId === 'string') await request('session/close', { sessionId })
      finish(null, models)
    })().catch((error: unknown) =>
      finish(error instanceof Error ? error : new Error(String(error)))
    )
  })
}

function acpErrorMessage(error: unknown) {
  const value = record(error)
  const data = record(value.data)
  const message = typeof value.message === 'string' ? value.message : 'The agent rejected the request.'
  const detail =
    typeof data.details === 'string' ? data.details : typeof data.message === 'string' ? data.message : null
  return detail ? `${message} (${detail})` : message
}

/**
 * Copilot over ACP with the lane's env, but in a throwaway COPILOT_HOME so the
 * session never lands in the user's session store. The user's sign-in
 * (`config.json`) and settings are copied in, and their saved providers file
 * is pointed at unless the lane sets its own provider (as the CLI then ignores it).
 */
export async function readCopilotModels(input: {
  binaryPath: string
  env: NodeJS.ProcessEnv
}): Promise<DesktopAgentCliModel[]> {
  const userHome = input.env.COPILOT_HOME?.trim() || path.join(os.homedir(), '.copilot')
  const home = await mkdtemp(path.join(os.tmpdir(), 'noop-copilot-models-'))
  try {
    for (const file of ['config.json', 'settings.json']) {
      await copyFile(path.join(userHome, file), path.join(home, file)).catch(() => undefined)
    }
    const providers =
      input.env.COPILOT_PROVIDERS_CONFIG?.trim() || path.join(userHome, 'providers.json')
    const useProviders =
      !input.env.COPILOT_PROVIDER_BASE_URL && (await stat(providers).then(() => true, () => false))
    return await readAcpSessionModels({
      binaryPath: input.binaryPath,
      args: COPILOT_ACP_ARGS,
      env: {
        ...input.env,
        COPILOT_HOME: home,
        ...(useProviders ? { COPILOT_PROVIDERS_CONFIG: providers } : {}),
      },
      cwd: home,
    })
  } finally {
    await rm(home, { recursive: true, force: true }).catch(() => undefined)
  }
}

export const AGENT_CLI_MODEL_READERS: Record<CliModelListAgentId, AgentCliModelsReader> = {
  opencode: async ({ binaryPath, env, cwd }) => {
    // One after the other: two OpenCode processes migrating a fresh data home's database race.
    const list = await runCliListCommand({ binaryPath, args: ['models', '--verbose'], env, ...(cwd ? { cwd } : {}) })
    const config = await runCliListCommand({ binaryPath, args: ['debug', 'config'], env, ...(cwd ? { cwd } : {}) })
    return parseOpenCodeModels(list, parseOpenCodeConfiguredModel(config))
  },
  copilot: ({ binaryPath, env }) => readCopilotModels({ binaryPath, env }),
  hermes: async ({ binaryPath, env }) => {
    const cwd = await mkdtemp(path.join(os.tmpdir(), 'noop-hermes-models-'))
    try {
      return await readAcpSessionModels({
        binaryPath,
        args: hermesAcpArgs(binaryPath),
        env: { ...env, TERMINAL_CWD: cwd },
        cwd,
      })
    } finally {
      await rm(cwd, { recursive: true, force: true }).catch(() => undefined)
    }
  },
  grok: async ({ binaryPath, env }) =>
    parseGrokModels(await runCliListCommand({ binaryPath, args: ['models'], env })),
  cursor: async ({ binaryPath, env }) =>
    parseCursorModels(await runCliListCommand({ binaryPath, args: ['models'], env })),
  pi: async ({ binaryPath, env }) =>
    parsePiRpcModels(
      await runCliListCommand({
        binaryPath,
        args: ['--mode', 'rpc', '--no-session'],
        env: { ...env, PI_NO_PTY: '1' },
        stdin: `${JSON.stringify({ id: PI_MODELS_REQUEST, type: 'get_available_models' })}\n${JSON.stringify({ id: PI_STATE_REQUEST, type: 'get_state' })}\n`,
        doneWhen: (stdout) =>
          stdout.includes(`"id":"${PI_MODELS_REQUEST}"`) &&
          stdout.includes(`"id":"${PI_STATE_REQUEST}"`) &&
          stdout.endsWith('\n'),
      })
    ),
}

const AGENT_LABELS: Record<CliModelListAgentId, string> = {
  opencode: 'OpenCode',
  grok: 'Grok',
  cursor: 'Cursor Agent',
  pi: 'Pi',
  copilot: 'GitHub Copilot',
  hermes: 'Hermes',
}

/** One list to keep current: an agent lane, read with the binary, env and cwd its driver uses. */
export type AgentCliModelsInput = {
  /** The agent id, or `agent:accountRef` for agents listed per account (Copilot). */
  id: string
  agentId: CliModelListAgentId
  binaryPath: string | null
  env: NodeJS.ProcessEnv
  cwd?: string
  /** Changes whenever the account, its auth/config files or the binary change (see agentCliModelsCacheKey). */
  cacheKey: string
}

/**
 * In-memory model lists per agent lane, read in the background from each CLI.
 * A lane is read again only when its cache key changes. Lists are never persisted.
 */
export class DesktopAgentCliModels {
  #entries = new Map<string, DesktopAgentCliModelsEntry>()
  #keys = new Map<string, string>()

  constructor(
    private readonly args: {
      onChange: () => void
      readers?: Record<CliModelListAgentId, AgentCliModelsReader>
    }
  ) {}

  get(id: string): DesktopAgentCliModelsEntry | undefined {
    return this.#entries.get(id)
  }

  /** Reads the lanes whose cache key changed; a lane with no binary (not installed) is dropped. */
  refresh(inputs: ReadonlyArray<AgentCliModelsInput>) {
    const readers = this.args.readers ?? AGENT_CLI_MODEL_READERS
    const stale = inputs.filter((input) => {
      if (!input.binaryPath) {
        // Dropping a list still needs a publish, so it counts as stale.
        const had = this.#keys.has(input.id) || this.#entries.has(input.id)
        this.#keys.delete(input.id)
        this.#entries.delete(input.id)
        return had
      }
      return this.#keys.get(input.id) !== input.cacheKey
    })
    if (stale.length === 0) return
    void Promise.all(
      stale.map(async (input) => {
        const { id, agentId, binaryPath, env, cwd, cacheKey } = input
        if (!binaryPath) return
        this.#keys.set(id, cacheKey)
        let entry: DesktopAgentCliModelsEntry
        try {
          const models = await readers[agentId]({ binaryPath, env, ...(cwd ? { cwd } : {}) })
          entry = {
            models,
            error:
              models.length > 0 ? null : `${AGENT_LABELS[agentId]} reported no available models.`,
          }
        } catch (error) {
          entry = {
            models: [],
            error:
              error instanceof Error && error.message
                ? error.message
                : `Could not read ${AGENT_LABELS[agentId]} models.`,
          }
        }
        // A newer key started another read meanwhile; that read's result wins.
        if (this.#keys.get(id) === cacheKey) this.#entries.set(id, entry)
      })
    ).then(() => this.args.onChange())
  }
}

/**
 * Cache key for one lane: the account identity and other plain parts, the
 * relevant env vars that are set (hashed here, so a replaced key re-reads the
 * list and no value leaves this function), and the mtime+size
 * of the binary and of the auth/config files the CLI reads. Only stats files.
 */
export async function agentCliModelsCacheKey(input: {
  parts: ReadonlyArray<string | null | undefined>
  env: NodeJS.ProcessEnv
  envNames: readonly string[]
  files: ReadonlyArray<string | null | undefined>
}): Promise<string> {
  const files = await Promise.all(
    input.files.map(async (file) => {
      if (!file) return '-'
      const info = await stat(file).catch(() => null)
      return info ? `${file}:${info.mtimeMs}:${info.size}` : `${file}:missing`
    })
  )
  const env = input.envNames.flatMap((name) => {
    const value = input.env[name]?.trim()
    return value ? [[name, value]] : []
  })
  return createHash('sha256')
    .update(JSON.stringify([input.parts, env, files]))
    .digest('hex')
}

function withDefault(models: DesktopAgentCliModel[]): DesktopAgentCliModel[] {
  if (models.length === 0 || models.some((model) => model.isDefault)) return models
  return models.map((model, index) => ({ ...model, isDefault: index === 0 }))
}

/** Drops unset fields; undefined when nothing is known. */
export function compactCapabilities(
  capabilities: { [K in keyof HarnessModelCapabilities]: HarnessModelCapabilities[K] | undefined }
): HarnessModelCapabilities | undefined {
  const known = Object.fromEntries(
    Object.entries(capabilities).filter(([, value]) => value !== undefined)
  ) as HarnessModelCapabilities
  return Object.keys(known).length > 0 ? known : undefined
}

function bool(value: unknown): boolean | undefined {
  return typeof value === 'boolean' ? value : undefined
}

function positive(value: unknown): number | undefined {
  return typeof value === 'number' && Number.isFinite(value) && value > 0 ? value : undefined
}

function record(value: unknown): Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : {}
}

function stripTerminalCodes(value: string) {
  return value.replace(/\u001b\[[0-?]*[ -/]*[@-~]/g, '')
}
