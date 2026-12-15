import { execFile, spawn } from 'node:child_process'
import { constants as fsConstants } from 'node:fs'
import { access, readdir, stat } from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'
import {
  DESKTOP_LOCAL_AGENT_CATALOG,
  type DesktopLocalAgentId,
} from '../shared/local-agents'

export type DeepAgentId = DesktopLocalAgentId

export type DeepAgentInstallSource =
  | 'explicit'
  | 'shell-path'
  | 'process-path'
  | 'windows-persisted-path'
  | 'install-dir'
export type DeepAgentDetectionRuntime = NodeJS.Platform | 'wsl'
export type DeepAgentRuntimeContext =
  | { kind: 'local' }
  | { kind: 'wsl'; distro?: string | null }
  | { kind: 'remote'; connectionId?: string | null }

export type DeepAgentCatalogEntry = {
  id: DeepAgentId
  detectCommand: string
  detectCommandAliases?: readonly string[]
  detectRequiredCommands?: readonly string[]
  detectUnsupportedRuntimes?: readonly DeepAgentDetectionRuntime[]
  launchCommand: string
}

export type DiscoveredDeepAgent = {
  id: DeepAgentId
  executablePath: string
  args: string[]
  catalogLaunchCommand: string
  source: DeepAgentInstallSource
}

export type DeepAgentDiscoveryResult = {
  agents: DiscoveredDeepAgent[]
  runtime: {
    kind: DeepAgentRuntimeContext['kind']
    supported: boolean
    exclusionReason?: 'non-local-runtime'
  }
  shellPath: {
    attempted: boolean
    ok: boolean
    fromCache: boolean
  }
  windowsPersistedPath: {
    attempted: boolean
    ok: boolean
    fromCache: boolean
  }
}

type ShellPathResult =
  | { ok: true; path: string }
  | {
      ok: false
      reason?: 'no-shell' | 'timeout' | 'spawn-error' | 'empty-path'
    }

type WindowsPersistedPathReadResult =
  | { ok: true; hklmPath?: string | null; hkcuPath?: string | null }
  | { ok: false }

export type DeepAgentDiscoveryOptions = {
  commandOverrides?: Partial<Record<DeepAgentId, string>>
  env?: NodeJS.ProcessEnv
  envPath?: string | null
  homePath?: string
  pathext?: string
  platform?: NodeJS.Platform
  readWindowsPersistedPath?: () => Promise<WindowsPersistedPathReadResult>
  runtimeContext?: DeepAgentRuntimeContext
  shellPath?: string | null
  shellTimeoutMs?: number
  spawnShellPath?: (
    shell: string,
    args: readonly ['-ilc', string]
  ) => Promise<ShellPathResult>
}

type DirectorySource = Exclude<DeepAgentInstallSource, 'explicit'>

const SHELL_PATH_MARKER = 'NOOP_DEEP_AGENT_PATH'
const DEFAULT_SHELL_TIMEOUT_MS = 5_000
const WINDOWS_REG_QUERY_TIMEOUT_MS = 5_000
const WINDOWS_PATH_REGISTRY_KEYS = [
  [
    'HKLM\\SYSTEM\\CurrentControlSet\\Control\\Session Manager\\Environment',
    'Path',
  ],
  ['HKCU\\Environment', 'Path'],
] as const

export const DEEP_AGENT_CATALOG: Record<DeepAgentId, DeepAgentCatalogEntry> =
  Object.fromEntries(
    DESKTOP_LOCAL_AGENT_CATALOG.map((entry) => [
      entry.id,
      {
        id: entry.id,
        detectCommand: entry.detectCommand,
        ...(entry.detectCommandAliases
          ? { detectCommandAliases: entry.detectCommandAliases }
          : {}),
        launchCommand: entry.launchCommand,
      } satisfies DeepAgentCatalogEntry,
    ])
  ) as Record<DeepAgentId, DeepAgentCatalogEntry>

const DEEP_AGENT_IDS = Object.keys(DEEP_AGENT_CATALOG) as DeepAgentId[]

let cachedShellPath: Promise<ShellPathResult> | null = null
let cachedWindowsPersistedPath: Promise<WindowsPersistedPathReadResult> | null =
  null

export function _resetDeepAgentDiscoveryCacheForTest(): void {
  cachedShellPath = null
  cachedWindowsPersistedPath = null
}

export async function discoverDeepAgents(
  options: DeepAgentDiscoveryOptions = {}
): Promise<DeepAgentDiscoveryResult> {
  return discoverDeepAgentsInner(options, false)
}

export async function refreshDeepAgentDiscovery(
  options: DeepAgentDiscoveryOptions = {}
): Promise<DeepAgentDiscoveryResult> {
  return discoverDeepAgentsInner(options, true)
}

async function discoverDeepAgentsInner(
  options: DeepAgentDiscoveryOptions,
  forceShellRefresh: boolean
): Promise<DeepAgentDiscoveryResult> {
  const platform = options.platform ?? process.platform
  const env = options.env ?? process.env
  const homePath = options.homePath ?? os.homedir()
  const runtimeContext = options.runtimeContext ?? { kind: 'local' }
  if (runtimeContext.kind !== 'local') {
    return {
      agents: [],
      runtime: {
        kind: runtimeContext.kind,
        supported: false,
        exclusionReason: 'non-local-runtime',
      },
      shellPath: { attempted: false, ok: false, fromCache: false },
      windowsPersistedPath: { attempted: false, ok: false, fromCache: false },
    }
  }

  const processPath = options.envPath ?? env.PATH ?? env.Path ?? ''
  const shell = selectShell(platform, options, env)
  const cachedBefore = !!cachedShellPath && !forceShellRefresh
  const windowsPathCachedBefore =
    !!cachedWindowsPersistedPath && !forceShellRefresh
  const shellPath = await hydrateShellPath(
    platform,
    shell,
    options,
    forceShellRefresh
  )
  const windowsPersistedPath = await hydrateWindowsPersistedPath(
    platform,
    options,
    forceShellRefresh
  )
  const directorySources = buildDirectorySources({
    homePath,
    pathValue: processPath,
    platform,
    shellPath: shellPath.ok ? shellPath.path : '',
    windowsPersistedPath: windowsPersistedPath.ok
      ? [
          windowsPersistedPath.hklmPath ?? '',
          windowsPersistedPath.hkcuPath ?? '',
        ].join(';')
      : '',
    windowsPersistedPathEnv: env,
  })
  const fallbackDirectories = await getFallbackDirectories(platform, homePath)
  for (const directory of fallbackDirectories) {
    directorySources.push({ directory, source: 'install-dir' })
  }

  const agents: DiscoveredDeepAgent[] = []
  for (const id of DEEP_AGENT_IDS) {
    const catalogEntry = DEEP_AGENT_CATALOG[id]
    if (catalogEntry.detectUnsupportedRuntimes?.includes(platform)) continue

    const override = options.commandOverrides?.[id]
    const explicit = override
      ? await resolveExplicitOverride(
          id,
          override,
          directorySources,
          platform,
          options.pathext
        )
      : null
    if (explicit) {
      agents.push(explicit)
      continue
    }

    const detected = await findFirstAgentCommand(
      catalogEntry,
      directorySources,
      platform,
      options.pathext
    )
    const required = await Promise.all(
      (catalogEntry.detectRequiredCommands ?? []).map((command) =>
        findExecutable(command, directorySources, platform, options.pathext)
      )
    )
    if (detected) {
      if (required.some((requiredCommand) => !requiredCommand)) continue
      agents.push({
        id,
        executablePath: detected.path,
        args: catalogLaunchArgs(catalogEntry),
        catalogLaunchCommand: catalogEntry.launchCommand,
        source: detected.source,
      })
    }
  }

  return {
    agents,
    runtime: { kind: 'local', supported: true },
    shellPath: {
      attempted: !!shell,
      ok: shellPath.ok,
      fromCache: cachedBefore,
    },
    windowsPersistedPath: {
      attempted: platform === 'win32',
      ok: windowsPersistedPath.ok,
      fromCache: windowsPathCachedBefore,
    },
  }
}

function selectShell(
  platform: NodeJS.Platform,
  options: DeepAgentDiscoveryOptions,
  env: NodeJS.ProcessEnv
): string | null {
  if (platform === 'win32') return null
  if (options.shellPath !== undefined) return options.shellPath
  return env.SHELL || (platform === 'darwin' ? '/bin/zsh' : '/bin/bash')
}

function hydrateWindowsPersistedPath(
  platform: NodeJS.Platform,
  options: DeepAgentDiscoveryOptions,
  force: boolean
): Promise<WindowsPersistedPathReadResult> {
  if (platform !== 'win32') return Promise.resolve({ ok: false })
  if (cachedWindowsPersistedPath && !force) return cachedWindowsPersistedPath
  cachedWindowsPersistedPath = options.readWindowsPersistedPath
    ? options.readWindowsPersistedPath()
    : readWindowsPersistedPath()
  return cachedWindowsPersistedPath
}

async function readWindowsPersistedPath(): Promise<WindowsPersistedPathReadResult> {
  const reads = await Promise.all(
    WINDOWS_PATH_REGISTRY_KEYS.map(([key, valueName]) =>
      readWindowsRegistryPathValue(key, valueName)
    )
  )
  if (reads.every((value) => value === null)) return { ok: false }
  return { ok: true, hklmPath: reads[0], hkcuPath: reads[1] }
}

function readWindowsRegistryPathValue(
  key: string,
  valueName: string
): Promise<string | null> {
  return new Promise((resolve) => {
    execFile(
      getWindowsRegExecutablePath(process.env),
      ['query', key, '/v', valueName],
      {
        encoding: 'utf8',
        timeout: WINDOWS_REG_QUERY_TIMEOUT_MS,
        windowsHide: true,
      },
      (error, stdout) => {
        if (error) {
          resolve(null)
          return
        }
        resolve(parseRegistryPathValue(String(stdout), valueName))
      }
    )
  })
}

function getWindowsRegExecutablePath(env: NodeJS.ProcessEnv): string {
  const systemRoot = env.SystemRoot ?? env.SYSTEMROOT ?? 'C:\\Windows'
  return path.win32.join(systemRoot, 'System32', 'reg.exe')
}

function parseRegistryPathValue(
  output: string,
  valueName: string
): string | null {
  const valuePattern = new RegExp(`^\\s*${valueName}\\s+REG_\\w+\\s+(.*)$`, 'i')
  for (const line of output.split(/\r?\n/)) {
    const match = valuePattern.exec(line)
    if (match) return match[1]?.trim() ?? ''
  }
  return null
}

function hydrateShellPath(
  platform: NodeJS.Platform,
  shell: string | null,
  options: DeepAgentDiscoveryOptions,
  force: boolean
): Promise<ShellPathResult> {
  if (platform === 'win32' || !shell) {
    return Promise.resolve({ ok: false, reason: 'no-shell' })
  }
  if (cachedShellPath && !force) return cachedShellPath
  const command = [
    `printf '%s' '__${SHELL_PATH_MARKER}__'`,
    `printf '%s' "$PATH"`,
    `printf '%s' '__${SHELL_PATH_MARKER}__'`,
  ].join('; ')
  cachedShellPath = options.spawnShellPath
    ? options.spawnShellPath(shell, ['-ilc', command])
    : spawnShellAndReadPath(shell, ['-ilc', command], options.shellTimeoutMs)
  return cachedShellPath
}

function spawnShellAndReadPath(
  shell: string,
  args: readonly ['-ilc', string],
  timeoutMs = DEFAULT_SHELL_TIMEOUT_MS
): Promise<ShellPathResult> {
  return new Promise((resolve) => {
    let stdout = ''
    let done = false
    const child = spawn(shell, [...args], {
      env: process.env,
      stdio: ['ignore', 'pipe', 'ignore'],
      detached: false,
    })

    const finish = (result: ShellPathResult) => {
      if (done) return
      done = true
      clearTimeout(timer)
      child.stdout.off('data', onStdout)
      child.off('error', onError)
      child.off('close', onClose)
      resolve(result)
    }
    const timer = setTimeout(() => {
      try {
        child.kill('SIGKILL')
      } catch {
        // ignore best-effort cleanup failure
      }
      finish({ ok: false, reason: 'timeout' })
    }, timeoutMs)
    const onStdout = (chunk: Buffer) => {
      stdout += chunk.toString('utf8')
    }
    const onError = () => finish({ ok: false, reason: 'spawn-error' })
    const onClose = () => {
      const parsed = parseShellPath(stdout)
      finish(
        parsed
          ? { ok: true, path: parsed }
          : { ok: false, reason: 'empty-path' }
      )
    }

    child.stdout.on('data', onStdout)
    child.on('error', onError)
    child.on('close', onClose)
  })
}

function expandWindowsEnvironmentVariables(
  value: string,
  env: NodeJS.ProcessEnv
): string {
  return value.replace(/%([^%]+)%/g, (match, rawName: string) => {
    const envKey = Object.keys(env).find(
      (key) => key.toLowerCase() === rawName.toLowerCase()
    )
    return envKey && env[envKey] ? env[envKey] : match
  })
}

function parseShellPath(stdout: string): string | null {
  const cleaned = stdout.replace(/\x1b\[[0-9;?]*[A-Za-z]/g, '')
  const marker = `__${SHELL_PATH_MARKER}__`
  const first = cleaned.indexOf(marker)
  const second =
    first >= 0 ? cleaned.indexOf(marker, first + marker.length) : -1
  if (first < 0 || second < 0) return null
  const value = cleaned.slice(first + marker.length, second).trim()
  return value || null
}

function buildDirectorySources(args: {
  homePath: string
  pathValue: string
  platform: NodeJS.Platform
  shellPath: string
  windowsPersistedPath: string
  windowsPersistedPathEnv: NodeJS.ProcessEnv
}): Array<{ directory: string; source: DirectorySource }> {
  const seen = new Set<string>()
  const directories: Array<{ directory: string; source: DirectorySource }> = []
  const append = (pathValue: string, source: DirectorySource) => {
    for (const directory of splitPath(pathValue, args.platform)) {
      const normalized = path.resolve(directory)
      if (seen.has(normalized)) continue
      seen.add(normalized)
      directories.push({ directory: normalized, source })
    }
  }

  append(args.shellPath, 'shell-path')
  append(args.pathValue, 'process-path')
  append(
    expandWindowsEnvironmentVariables(
      args.windowsPersistedPath,
      args.windowsPersistedPathEnv
    ),
    'windows-persisted-path'
  )
  return directories
}

function splitPath(
  value: string | null | undefined,
  platform: NodeJS.Platform
): string[] {
  if (!value) return []
  const delimiter = platform === 'win32' ? ';' : ':'
  return value
    .split(delimiter)
    .map((entry) => entry.trim())
    .filter(Boolean)
}

async function getFallbackDirectories(
  platform: NodeJS.Platform,
  homePath: string
): Promise<string[]> {
  const directories: string[] = [
    ...(await getNvmDirectories(homePath)),
    path.join(homePath, '.volta', 'bin'),
    path.join(homePath, '.asdf', 'shims'),
    path.join(homePath, '.fnm', 'aliases', 'default', 'bin'),
    path.join(homePath, '.local', 'share', 'mise', 'shims'),
    path.join(homePath, '.local', 'bin'),
  ]

  if (platform === 'win32') {
    directories.push(
      path.join(homePath, 'AppData', 'Roaming', 'npm'),
      path.join(homePath, 'AppData', 'Local', 'pnpm'),
      path.join(homePath, 'AppData', 'Local', 'Yarn', 'bin')
    )
  } else {
    directories.push(
      platform === 'darwin'
        ? path.join(homePath, 'Library', 'pnpm')
        : path.join(homePath, '.local', 'share', 'pnpm'),
      path.join(homePath, '.yarn', 'bin')
    )
  }

  directories.push(path.join(homePath, '.bun', 'bin'))
  return [...new Set(directories.map((directory) => path.normalize(directory)))]
}

async function getNvmDirectories(homePath: string): Promise<string[]> {
  const versionsRoot = path.join(homePath, '.nvm', 'versions', 'node')
  try {
    const entries = await readdir(versionsRoot, { withFileTypes: true })
    return entries
      .filter((entry) => entry.isDirectory())
      .map((entry) => entry.name)
      .sort(compareVersionDesc)
      .map((version) => path.join(versionsRoot, version, 'bin'))
  } catch {
    return []
  }
}

function compareVersionDesc(left: string, right: string): number {
  const leftParts = parseVersion(left)
  const rightParts = parseVersion(right)
  const length = Math.max(leftParts.length, rightParts.length)
  for (let index = 0; index < length; index += 1) {
    const delta = (rightParts[index] ?? 0) - (leftParts[index] ?? 0)
    if (delta !== 0) return delta
  }
  return right.localeCompare(left)
}

function parseVersion(value: string): number[] {
  return value
    .replace(/^v/i, '')
    .split('.')
    .map((segment) => Number.parseInt(segment, 10))
    .map((segment) => (Number.isFinite(segment) ? segment : 0))
}

async function resolveExplicitOverride(
  id: DeepAgentId,
  command: string,
  directorySources: Array<{ directory: string; source: DirectorySource }>,
  platform: NodeJS.Platform,
  pathext: string | undefined
): Promise<DiscoveredDeepAgent | null> {
  const parsed = parseSafeCommandArgv(command)
  if (!parsed) return null
  const executableToken = parsed[0]
  const args = parsed.slice(1)
  if (isPathLikeCommand(executableToken, platform)) {
    if (!(await isExecutableFile(executableToken, platform))) return null
    return {
      id,
      executablePath: executableToken,
      args,
      catalogLaunchCommand: DEEP_AGENT_CATALOG[id].launchCommand,
      source: 'explicit',
    }
  }
  const resolved = await findExecutable(
    executableToken,
    directorySources,
    platform,
    pathext
  )
  if (!resolved) return null
  return {
    id,
    executablePath: resolved.path,
    args,
    catalogLaunchCommand: DEEP_AGENT_CATALOG[id].launchCommand,
    source: 'explicit',
  }
}

function parseSafeCommandArgv(command: string): string[] | null {
  const trimmed = command.trim()
  if (!trimmed) return null
  const tokens: string[] = []
  let token = ''
  let quote: '"' | "'" | null = null
  let escaped = false

  for (let index = 0; index < trimmed.length; index += 1) {
    const char = trimmed[index]
    if (escaped) {
      token += char
      escaped = false
      continue
    }
    if (char === '\\' && quote !== "'") {
      const next = trimmed[index + 1]
      if (
        next &&
        (/\s/.test(next) || next === '"' || next === "'" || next === '\\')
      ) {
        escaped = true
        continue
      }
      token += char
      continue
    }
    if (quote) {
      if (char === quote) {
        quote = null
        continue
      }
      token += char
      continue
    }
    if (char === '"' || char === "'") {
      quote = char
      continue
    }
    if (/\s/.test(char)) {
      if (token) {
        tokens.push(token)
        token = ''
      }
      continue
    }
    token += char
  }
  if (escaped || quote)
    throw new Error('Unsupported explicit agent command syntax.')
  if (token) tokens.push(token)
  if (tokens.length === 0) return null
  if (tokens.some(containsShellMetacharacter)) {
    throw new Error(
      'Explicit agent command must be a safe executable path plus argv.'
    )
  }
  return tokens
}

function containsShellMetacharacter(token: string): boolean {
  return /[|&;<>`$\n\r]/.test(token)
}

function isPathLikeCommand(
  command: string,
  platform: NodeJS.Platform
): boolean {
  return (
    path.isAbsolute(command) ||
    command.includes('/') ||
    (platform === 'win32' && /^[a-zA-Z]:\\/.test(command)) ||
    command.includes('\\')
  )
}

function catalogLaunchArgs(entry: DeepAgentCatalogEntry): string[] {
  const tokens = parseSafeCommandArgv(entry.launchCommand) ?? []
  if (tokens.length === 0) return []
  const executableNames = new Set([
    entry.detectCommand,
    ...(entry.detectCommandAliases ?? []),
  ])
  return executableNames.has(tokens[0] ?? '') ? tokens.slice(1) : tokens
}

async function findFirstAgentCommand(
  entry: DeepAgentCatalogEntry,
  directorySources: Array<{ directory: string; source: DirectorySource }>,
  platform: NodeJS.Platform,
  pathext?: string
): Promise<{ path: string; source: DirectorySource } | null> {
  for (const command of [
    entry.detectCommand,
    ...(entry.detectCommandAliases ?? []),
  ]) {
    const detected = await findExecutable(
      command,
      directorySources,
      platform,
      pathext
    )
    if (detected) return detected
  }
  return null
}

async function findExecutable(
  command: string,
  directorySources: Array<{ directory: string; source: DirectorySource }>,
  platform: NodeJS.Platform,
  pathext?: string
): Promise<{ path: string; source: DirectorySource } | null> {
  const names = executableNames(command, platform, pathext)
  for (const { directory, source } of directorySources) {
    const actualNames =
      platform === 'win32' ? await getWindowsDirectoryNameMap(directory) : null
    for (const name of names) {
      const actualName = actualNames?.get(name.toLowerCase()) ?? name
      const candidate = path.join(directory, actualName)
      if (await isExecutableFile(candidate, platform))
        return { path: candidate, source }
    }
  }
  return null
}

async function getWindowsDirectoryNameMap(
  directory: string
): Promise<Map<string, string>> {
  try {
    const entries = await readdir(directory)
    return new Map(entries.map((entry) => [entry.toLowerCase(), entry]))
  } catch {
    return new Map()
  }
}

function executableNames(
  command: string,
  platform: NodeJS.Platform,
  pathext?: string
): string[] {
  if (platform !== 'win32') return [command]
  const extension = path.extname(command)
  if (extension) return [command]
  const suffixes = splitPathext(pathext)
  return [...suffixes.map((suffix) => `${command}${suffix}`), command]
}

function splitPathext(pathext: string | undefined): string[] {
  const raw = pathext || '.COM;.EXE;.BAT;.CMD'
  return [
    ...new Set(
      raw
        .split(';')
        .map((entry) => entry.trim())
        .filter(Boolean)
        .flatMap((entry) => [entry.toLowerCase(), entry.toUpperCase()])
    ),
  ]
}

async function isExecutableFile(
  candidate: string,
  platform: NodeJS.Platform
): Promise<boolean> {
  try {
    const stats = await stat(candidate)
    if (!stats.isFile()) return false
    if (platform === 'win32') return true
    await access(candidate, fsConstants.X_OK)
    return true
  } catch {
    return false
  }
}
