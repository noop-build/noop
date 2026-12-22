import {
  spawnSync,
  type ChildProcess,
} from 'node:child_process'
import { constants } from 'node:fs'
import { lstat, open, realpath } from 'node:fs/promises'
import net from 'node:net'
import os from 'node:os'
import path from 'node:path'
import crossSpawn from 'cross-spawn'

export type DesktopLocalPreviewStatus = {
  status: 'stopped' | 'starting' | 'running' | 'failed'
  url?: string
  port?: number
  error?: string
  reasonCode?: DesktopLocalPreviewReasonCode
}

export type DesktopLocalPreviewReasonCode =
  | 'invalid_manifest'
  | 'package_manager_unavailable'
  | 'process_exited'
  | 'unsupported_bind_contract'
  | 'bind_failed'
  | 'bind_collision_exhausted'
  | 'port_allocation_failed'
  | 'launch_failed'

export class DesktopLocalPreviewPublicError extends Error {
  constructor(
    readonly reasonCode: DesktopLocalPreviewReasonCode,
    message: string
  ) {
    super(message)
  }
}

type DesktopLocalPreviewBindContract = {
  mode: 'scriptArgs'
  hostFlag: string
  portFlag: string
  strictPortFlag?: string
}

type DesktopLocalPreviewManifest = {
  packageManager?: unknown
  scripts?: { dev?: unknown }
  bindContract?: DesktopLocalPreviewBindContract
}

type PreviewEntry = {
  child: ChildProcess
  status: DesktopLocalPreviewStatus
  root: string
  logs: string
  stopping: boolean
}

type PendingPreviewStart = {
  root: string
  cancelled: boolean
  startup: Promise<DesktopLocalPreviewStatus>
}

const MAX_PACKAGE_JSON_BYTES = 256 * 1024
const MAX_LOG_BYTES = 16 * 1024
const DEFAULT_STARTUP_TIMEOUT_MS = 15_000
const STOP_TIMEOUT_MS = 2_000
const PACKAGE_MANAGER_PROBE_TIMEOUT_MS = 3_000
const PREVIEW_BIND_ATTEMPTS = 3
const LONG_FLAG = /^--[A-Za-z][A-Za-z0-9-]{0,48}$/

function isRecord(value: unknown): value is Record<string, unknown> {
  return Boolean(value) && typeof value === 'object' && !Array.isArray(value)
}

function hasExactKeys(value: Record<string, unknown>, allowed: string[]) {
  return Object.keys(value).every((key) => allowed.includes(key))
}

function invalidManifest(): never {
  throw new DesktopLocalPreviewPublicError(
    'invalid_manifest',
    'package.json has an invalid noop.desktopLocalPreview contract.'
  )
}

function parseBindContract(parsed: Record<string, unknown>) {
  if (!Object.prototype.hasOwnProperty.call(parsed, 'noop')) return undefined
  if (!isRecord(parsed.noop)) invalidManifest()
  if (!Object.prototype.hasOwnProperty.call(parsed.noop, 'desktopLocalPreview')) {
    return undefined
  }
  const contract = parsed.noop.desktopLocalPreview
  if (
    !isRecord(contract) ||
    !hasExactKeys(contract, ['version', 'bind']) ||
    contract.version !== 1 ||
    !isRecord(contract.bind) ||
    !hasExactKeys(contract.bind, [
      'mode',
      'hostFlag',
      'portFlag',
      'strictPortFlag',
    ]) ||
    contract.bind.mode !== 'scriptArgs' ||
    typeof contract.bind.hostFlag !== 'string' ||
    !LONG_FLAG.test(contract.bind.hostFlag) ||
    typeof contract.bind.portFlag !== 'string' ||
    !LONG_FLAG.test(contract.bind.portFlag) ||
    (contract.bind.strictPortFlag !== undefined &&
      (typeof contract.bind.strictPortFlag !== 'string' ||
        !LONG_FLAG.test(contract.bind.strictPortFlag)))
  ) {
    invalidManifest()
  }
  const flags = [
    contract.bind.hostFlag,
    contract.bind.portFlag,
    contract.bind.strictPortFlag,
  ].filter((value): value is string => Boolean(value))
  if (new Set(flags).size !== flags.length) invalidManifest()
  return contract.bind as DesktopLocalPreviewBindContract
}

async function allocateLoopbackPort() {
  return await new Promise<number>((resolve, reject) => {
    const reservation = net.createServer()
    reservation.once('error', reject)
    reservation.listen(0, '127.0.0.1', () => {
      const address = reservation.address()
      reservation.close(() => {
        if (!address || typeof address === 'string') {
          reject(new Error('Could not allocate a local preview port.'))
          return
        }
        resolve(address.port)
      })
    })
  })
}

async function readPackageJson(root: string): Promise<DesktopLocalPreviewManifest> {
  try {
    if ((await realpath(root)) !== root) invalidManifest()
    const packagePath = path.join(root, 'package.json')
    const packageStat = await lstat(packagePath)
    if (
      !packageStat.isFile() ||
      packageStat.isSymbolicLink() ||
      packageStat.size > MAX_PACKAGE_JSON_BYTES
    ) {
      invalidManifest()
    }
    const handle = await open(
      packagePath,
      constants.O_RDONLY | (constants.O_NOFOLLOW ?? 0)
    )
    try {
      const descriptorStat = await handle.stat()
      if (
        !descriptorStat.isFile() ||
        descriptorStat.size > MAX_PACKAGE_JSON_BYTES
      ) {
        invalidManifest()
      }
      const parsed = JSON.parse(
        await handle.readFile({ encoding: 'utf8' })
      ) as unknown
      if (!isRecord(parsed)) invalidManifest()
      if (
        !isRecord(parsed.scripts) ||
        typeof parsed.scripts.dev !== 'string' ||
        !parsed.scripts.dev.trim()
      ) {
        invalidManifest()
      }
      return {
        packageManager: parsed.packageManager,
        scripts: parsed.scripts,
        bindContract: parseBindContract(parsed),
      }
    } finally {
      await handle.close()
    }
  } catch (error) {
    if (error instanceof DesktopLocalPreviewPublicError) throw error
    invalidManifest()
  }
}

async function existingRegularFile(root: string, name: string) {
  const entry = await lstat(path.join(root, name)).catch(
    (error: NodeJS.ErrnoException) => {
      if (error.code === 'ENOENT') return null
      throw error
    }
  )
  if (!entry) return false
  if (!entry.isFile() || entry.isSymbolicLink()) {
    throw new Error(`${name} must be a regular file.`)
  }
  return true
}

export async function selectDesktopPackageManager(
  root: string,
  manifest: { packageManager?: unknown }
) {
  const packageLock = await existingRegularFile(root, 'package-lock.json')
  const npmShrinkwrap = await existingRegularFile(root, 'npm-shrinkwrap.json')
  const bunLock = await existingRegularFile(root, 'bun.lock')
  const bunBinaryLock = await existingRegularFile(root, 'bun.lockb')
  const lockfiles = {
    pnpm: await existingRegularFile(root, 'pnpm-lock.yaml'),
    npm: packageLock || npmShrinkwrap,
    yarn: await existingRegularFile(root, 'yarn.lock'),
    bun: bunLock || bunBinaryLock,
  }
  const locked = Object.entries(lockfiles)
    .filter(([, present]) => present)
    .map(([manager]) => manager)
  const declared =
    typeof manifest.packageManager === 'string'
      ? /^(pnpm|npm|yarn|bun)@/.exec(manifest.packageManager.trim())?.[1]
      : undefined
  if (typeof manifest.packageManager === 'string' && !declared) {
    invalidManifest()
  }
  if (declared) {
    if (locked.some((manager) => manager !== declared)) {
      invalidManifest()
    }
    return declared
  }
  if (locked.length > 1) invalidManifest()
  return locked[0] ?? 'npm'
}

function developerToolPath(source: NodeJS.ProcessEnv) {
  const home = source.HOME?.trim() || os.homedir()
  const candidates = [
    ...(source.PATH || '').split(path.delimiter),
    source.PNPM_HOME,
    '/opt/homebrew/bin',
    '/usr/local/bin',
    path.join(home, '.local', 'bin'),
    path.join(home, '.local', 'share', 'pnpm'),
    path.join(home, 'Library', 'pnpm'),
    path.join(home, '.bun', 'bin'),
    path.join(home, '.npm-global', 'bin'),
    path.join(home, '.volta', 'bin'),
    source.APPDATA ? path.join(source.APPDATA, 'npm') : undefined,
    source.LOCALAPPDATA ? path.join(source.LOCALAPPDATA, 'pnpm') : undefined,
  ]
  return [...new Set(candidates.filter((entry): entry is string => Boolean(entry)))]
    .join(path.delimiter)
}

export function desktopProjectChildEnv(
  nodeEnv: 'development' | 'production',
  overrides: NodeJS.ProcessEnv = {}
): NodeJS.ProcessEnv {
  const allowed = [
    'PATH',
    'HOME',
    'TMPDIR',
    'TMP',
    'TEMP',
    'SHELL',
    'LANG',
    'LC_ALL',
    'LC_CTYPE',
    'SYSTEMROOT',
    'WINDIR',
    'COMSPEC',
    'PATHEXT',
  ]
  const env = Object.fromEntries(
    allowed.flatMap((key) =>
      typeof process.env[key] === 'string' ? [[key, process.env[key]]] : []
    )
  )
  return {
    ...env,
    PATH: developerToolPath(process.env),
    NODE_ENV: nodeEnv,
    ...overrides,
  }
}

type PackageManagerCommand = {
  command: string
  prefixArgs: string[]
}

function probePackageManager(command: PackageManagerCommand) {
  const result = crossSpawn.sync(
    command.command,
    [...command.prefixArgs, '--version'],
    {
      env: desktopProjectChildEnv('development'),
      shell: false,
      encoding: 'utf8',
      timeout: PACKAGE_MANAGER_PROBE_TIMEOUT_MS,
      maxBuffer: 64 * 1024,
      windowsHide: true,
    }
  )
  return {
    ok: result.status === 0 && !result.error,
    missing: (result.error as NodeJS.ErrnoException | undefined)?.code === 'ENOENT',
  }
}

export function resolveDesktopPackageManagerCommand(
  packageManager: string
): PackageManagerCommand {
  const direct = { command: packageManager, prefixArgs: [] }
  const directProbe = probePackageManager(direct)
  if (directProbe.ok) return direct
  if (!directProbe.missing) {
    throw new DesktopLocalPreviewPublicError(
      'package_manager_unavailable',
      `${packageManager} is not available to start this project.`
    )
  }

  if (packageManager === 'pnpm' || packageManager === 'yarn') {
    const corepack = { command: 'corepack', prefixArgs: [packageManager] }
    if (probePackageManager(corepack).ok) return corepack
  }
  throw new DesktopLocalPreviewPublicError(
    'package_manager_unavailable',
    `${packageManager} is not available to start this project.`
  )
}

function devScriptArgs(
  packageManager: string,
  contract: DesktopLocalPreviewBindContract | undefined,
  port: number
) {
  const args = ['run', 'dev']
  if (!contract) return args
  if (packageManager === 'npm') args.push('--')
  args.push(
    contract.hostFlag,
    '127.0.0.1',
    contract.portFlag,
    String(port)
  )
  if (contract.strictPortFlag) args.push(contract.strictPortFlag)
  return args
}

function waitForExit(child: ChildProcess, timeoutMs: number) {
  if (child.exitCode !== null || child.signalCode !== null) return Promise.resolve(true)
  return new Promise<boolean>((resolve) => {
    const timeout = setTimeout(() => resolve(false), timeoutMs)
    child.once('exit', () => {
      clearTimeout(timeout)
      resolve(true)
    })
  })
}

function processGroupIsAlive(pid: number) {
  try {
    process.kill(-pid, 0)
    return true
  } catch (error) {
    return (error as NodeJS.ErrnoException).code !== 'ESRCH'
  }
}

async function waitForProcessGroup(pid: number, timeoutMs: number) {
  const deadline = Date.now() + timeoutMs
  while (Date.now() < deadline) {
    if (!processGroupIsAlive(pid)) return true
    await new Promise((resolve) => setTimeout(resolve, 25))
  }
  return !processGroupIsAlive(pid)
}

export async function terminateDesktopProcessTree(child: ChildProcess) {
  if (!child.pid) return
  const pid = child.pid
  if (process.platform === 'win32') {
    const windowsRoot =
      process.env.SystemRoot?.trim() ||
      process.env.WINDIR?.trim() ||
      'C:\\Windows'
    const result = spawnSync(
      path.join(windowsRoot, 'System32', 'taskkill.exe'),
      ['/pid', String(pid), '/T', '/F'],
      {
        stdio: 'ignore',
      }
    )
    if (
      (result.error || result.status !== 0) &&
      child.exitCode === null &&
      child.signalCode === null
    ) {
      child.kill('SIGKILL')
    }
    if (
      !(await waitForExit(child, STOP_TIMEOUT_MS)) &&
      child.exitCode === null &&
      child.signalCode === null
    ) {
      child.kill('SIGKILL')
      await waitForExit(child, STOP_TIMEOUT_MS)
    }
    return
  }
  try {
    process.kill(-pid, 'SIGTERM')
  } catch {
    if (child.exitCode === null && child.signalCode === null) child.kill('SIGTERM')
  }
  if (await waitForProcessGroup(pid, STOP_TIMEOUT_MS)) return
  try {
    process.kill(-pid, 'SIGKILL')
  } catch {
    if (child.exitCode === null && child.signalCode === null) child.kill('SIGKILL')
  }
  await waitForProcessGroup(pid, STOP_TIMEOUT_MS)
}

export function createDesktopLocalPreviewManager(options: {
  startupTimeoutMs?: number
} = {}) {
  const entries = new Map<string, PreviewEntry>()
  const pendingStarts = new Map<string, PendingPreviewStart>()
  const startupTimeoutMs = options.startupTimeoutMs ?? DEFAULT_STARTUP_TIMEOUT_MS
  const key = (userId: string, projectId: string) => `${userId}\0${projectId}`

  function publicStatus(entry: PreviewEntry | undefined): DesktopLocalPreviewStatus {
    return entry ? { ...entry.status } : { status: 'stopped' }
  }

  async function stop(userId: string, projectId: string) {
    const projectKey = key(userId, projectId)
    const pending = pendingStarts.get(projectKey)
    if (pending) pending.cancelled = true
    const entry = entries.get(projectKey)
    if (entry) {
      entry.stopping = true
      await terminateDesktopProcessTree(entry.child)
    }
    await pending?.startup.catch(() => undefined)
    entries.delete(projectKey)
    if (pendingStarts.get(projectKey) === pending) pendingStarts.delete(projectKey)
    return { status: 'stopped' as const }
  }

  async function stopAll() {
    await Promise.all(
      [...new Set([...entries.keys(), ...pendingStarts.keys()])].map((projectKey) => {
        const separator = projectKey.indexOf('\0')
        return stop(
          projectKey.slice(0, separator),
          projectKey.slice(separator + 1)
        )
      })
    )
  }

  async function start(args: {
    userId: string
    projectId: string
    canonicalRoot: string
  }) {
    const projectKey = key(args.userId, args.projectId)
    const pending = pendingStarts.get(projectKey)
    if (pending) {
      if (pending.root === args.canonicalRoot) return await pending.startup
      pending.cancelled = true
      await pending.startup.catch(() => undefined)
    }
    const current = entries.get(projectKey)
    if (current) {
      if (current.root !== args.canonicalRoot) await stop(args.userId, args.projectId)
      else if (current.status.status === 'running') return publicStatus(current)
      else await stop(args.userId, args.projectId)
    }

    const nextPending: PendingPreviewStart = {
      root: args.canonicalRoot,
      cancelled: false,
      startup: Promise.resolve({ status: 'stopped' }),
    }
    nextPending.startup = (async (): Promise<DesktopLocalPreviewStatus> => {
      const manifest = await readPackageJson(args.canonicalRoot)
      const packageManager = await selectDesktopPackageManager(args.canonicalRoot, manifest)
      const packageManagerCommand = resolveDesktopPackageManagerCommand(packageManager)

      for (let attempt = 0; attempt < PREVIEW_BIND_ATTEMPTS; attempt += 1) {
        if (nextPending.cancelled) return { status: 'stopped' }
        let port: number
        try {
          port = await allocateLoopbackPort()
        } catch {
          return {
            status: 'failed',
            reasonCode: 'port_allocation_failed',
            error: 'Preview could not reserve a loopback port.',
          }
        }
        if (nextPending.cancelled) return { status: 'stopped' }
        const url = `http://127.0.0.1:${port}`
        const child = crossSpawn(
          packageManagerCommand.command,
          [
            ...packageManagerCommand.prefixArgs,
            ...devScriptArgs(packageManager, manifest.bindContract, port),
          ],
          {
            cwd: args.canonicalRoot,
            env: desktopProjectChildEnv('development', {
              HOST: '127.0.0.1',
              HOSTNAME: '127.0.0.1',
              PORT: String(port),
            }),
            shell: false,
            detached: process.platform !== 'win32',
            stdio: ['ignore', 'pipe', 'pipe'],
          }
        )
        const entry: PreviewEntry = {
          child,
          root: args.canonicalRoot,
          logs: '',
          stopping: false,
          status: { status: 'starting', port },
        }
        const appendLog = (chunk: unknown) => {
          // Rolling log window, only pattern-matched for a bind collision that
          // ends the process; it is never surfaced as error text, so tail is right.
          entry.logs = `${entry.logs}${String(chunk)}`.slice(-MAX_LOG_BYTES)
        }
        child.stdout?.on('data', appendLog)
        child.stderr?.on('data', appendLog)
        child.once('close', (code, signal) => {
          if (entry.stopping || entries.get(projectKey) !== entry) return
          entry.status = {
            status: 'failed',
            reasonCode: 'process_exited',
            error: 'The dev server process exited before preview became ready.',
          }
        })
        child.once('error', (error) => {
          if (entries.get(projectKey) !== entry) return
          entry.status = {
            status: 'failed',
            reasonCode: 'launch_failed',
            error: 'The preview process could not be launched.',
          }
        })
        entries.set(projectKey, entry)

        const deadline = Date.now() + startupTimeoutMs
        while (Date.now() < deadline) {
          if (
            nextPending.cancelled ||
            entry.stopping ||
            entries.get(projectKey) !== entry
          ) {
            entry.stopping = true
            await terminateDesktopProcessTree(entry.child)
            return { status: 'stopped' }
          }
          if (entry.status.status === 'failed') break
          try {
            const response = await fetch(url, {
              redirect: 'manual',
              signal: AbortSignal.timeout(500),
            })
            if (response.status > 0) {
              entry.status = { status: 'running', url, port }
              return publicStatus(entry)
            }
          } catch {
            // The fixed loopback endpoint is not ready yet.
          }
          await new Promise((resolve) => setTimeout(resolve, 100))
        }

        if (entry.status.status !== 'failed') {
          entry.status = {
            status: 'failed',
            reasonCode: manifest.bindContract
              ? 'bind_failed'
              : 'unsupported_bind_contract',
            error: manifest.bindContract
              ? 'The dev server did not bind the assigned loopback port.'
              : 'The dev server did not use the assigned loopback port. Add noop.desktopLocalPreview to package.json.',
          }
        }
        const bindCollision = /EADDRINUSE|address already in use/i.test(entry.logs)
        const shouldRetry =
          bindCollision &&
          !nextPending.cancelled &&
          attempt + 1 < PREVIEW_BIND_ATTEMPTS
        entry.stopping = true
        await terminateDesktopProcessTree(entry.child)
        if (shouldRetry) {
          if (entries.get(projectKey) === entry) entries.delete(projectKey)
          continue
        }
        if (bindCollision) {
          entry.status = {
            status: 'failed',
            reasonCode: 'bind_collision_exhausted',
            error: 'The dev server could not bind an available loopback port.',
          }
        }
        return publicStatus(entry)
      }
      return {
        status: 'failed',
        reasonCode: 'port_allocation_failed',
        error: 'Preview could not reserve a loopback port.',
      }
    })().finally(() => {
      if (pendingStarts.get(projectKey) === nextPending) {
        pendingStarts.delete(projectKey)
      }
    })
    pendingStarts.set(projectKey, nextPending)
    return await nextPending.startup
  }

  return {
    status(userId: string, projectId: string) {
      return publicStatus(entries.get(key(userId, projectId)))
    },
    start,
    stop,
    stopAll,
  }
}
