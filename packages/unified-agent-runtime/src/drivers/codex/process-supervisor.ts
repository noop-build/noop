import { spawn, type ChildProcessWithoutNullStreams } from 'node:child_process'
import { closeSync, openSync, readSync } from 'node:fs'
import { CodexDriverError } from './errors.js'

export class CodexProcessSupervisor {
  readonly child: ChildProcessWithoutNullStreams
  readonly generation: number
  readonly #stderrLimitBytes: number
  #stderrTail = Buffer.alloc(0)
  #exited = false
  readonly #exit: Promise<void>
  readonly #ownsProcessGroup: boolean

  constructor(options: {
    binaryPath: string
    codexHome: string
    configOverrides?: string[]
    environment?: NodeJS.ProcessEnv
    generation: number
    stderrLimitBytes: number
  }) {
    this.generation = options.generation
    this.#stderrLimitBytes = options.stderrLimitBytes
    this.#ownsProcessGroup = process.platform !== 'win32'
    const invocation = resolveCodexProcessInvocation(
      options.binaryPath,
      options.configOverrides ?? []
    )
    const codexEnvironment = sanitizeCodexEnvironment(
      process.env,
      options.environment
    )
    this.child = spawn(invocation.command, invocation.args, {
      detached: this.#ownsProcessGroup,
      env: {
        ...codexEnvironment,
        CODEX_HOME: options.codexHome,
      },
      stdio: ['pipe', 'pipe', 'pipe'],
    })
    this.child.stderr.on('data', (chunk: Buffer) => this.#appendStderr(chunk))
    this.#exit = new Promise((resolve, reject) => {
      this.child.once('error', reject)
      this.child.once('exit', () => {
        this.#exited = true
        resolve()
      })
    })
  }

  get processId(): number {
    const processId = this.child.pid
    if (processId === undefined) {
      throw new CodexDriverError(
        'driver_process_exited',
        'Codex process did not receive a PID.'
      )
    }
    return processId
  }

  stderrTail(): string {
    return this.#stderrTail.toString('utf8')
  }

  async stop(options: {
    cooperativeTimeoutMs: number
    forcedTimeoutMs: number
  }): Promise<void> {
    if (!this.#exited) {
      this.child.stdin.end()
      if (!(await settlesWithin(this.#exit, options.cooperativeTimeoutMs))) {
        this.#signalOwnedProcesses('SIGTERM')
        if (!(await settlesWithin(this.#exit, options.forcedTimeoutMs))) {
          this.#signalOwnedProcesses('SIGKILL')
          await settlesWithin(this.#exit, options.forcedTimeoutMs)
        }
      }
    }
    await this.#stopRemainingProcessGroup(options.forcedTimeoutMs)
  }

  #signalOwnedProcesses(signal: NodeJS.Signals) {
    try {
      if (this.#ownsProcessGroup) process.kill(-this.processId, signal)
      else this.child.kill(signal)
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== 'ESRCH') throw error
    }
  }

  async #stopRemainingProcessGroup(timeoutMs: number) {
    if (!this.#ownsProcessGroup || !this.#processGroupAlive()) return
    this.#signalOwnedProcesses('SIGTERM')
    if (await waitsUntil(() => !this.#processGroupAlive(), timeoutMs)) return
    this.#signalOwnedProcesses('SIGKILL')
    await waitsUntil(() => !this.#processGroupAlive(), timeoutMs)
  }

  #processGroupAlive() {
    try {
      process.kill(-this.processId, 0)
      return true
    } catch (error) {
      return (error as NodeJS.ErrnoException).code !== 'ESRCH'
    }
  }

  #appendStderr(chunk: Buffer) {
    this.#stderrTail = Buffer.concat([this.#stderrTail, chunk])
    if (this.#stderrTail.byteLength > this.#stderrLimitBytes) {
      this.#stderrTail = this.#stderrTail.subarray(
        this.#stderrTail.byteLength - this.#stderrLimitBytes
      )
    }
  }
}

/**
 * Codex runs with the user's own environment as-is (provider keys, config
 * overrides, ...), so their own Codex setup applies. Only Noop's runtime
 * internals and the Copilot token Noop injects for OpenCode/Pi lanes are
 * dropped; the lane overlay (its own API key) wins last.
 */
export function sanitizeCodexEnvironment(
  environment: NodeJS.ProcessEnv,
  overlay: NodeJS.ProcessEnv = {}
) {
  const base = Object.fromEntries(
    Object.entries(environment).filter(
      ([name]) =>
        name !== 'COPILOT_GITHUB_TOKEN' && !name.startsWith('NOOP_RUNTIME_')
    )
  )
  return { ...base, ...overlay }
}

function resolveCodexProcessInvocation(
  binaryPath: string,
  configOverrides: string[]
) {
  const args = [
    ...configOverrides.flatMap((value) => ['-c', value]),
    'app-server',
  ]
  if (process.platform !== 'win32' || !hasNodeShebang(binaryPath)) {
    return {
      command: binaryPath,
      args,
    }
  }
  return {
    command: process.execPath,
    args: [binaryPath, ...args],
  }
}

function hasNodeShebang(binaryPath: string) {
  let descriptor: number | undefined
  try {
    descriptor = openSync(binaryPath, 'r')
    const buffer = Buffer.alloc(128)
    const length = readSync(descriptor, buffer, 0, buffer.length, 0)
    const firstLine = buffer
      .subarray(0, length)
      .toString('utf8')
      .split(/\r?\n/, 1)[0]
    return /^#!\s*\/usr\/bin\/env\s+node(?:\s|$)/.test(firstLine)
  } catch {
    return false
  } finally {
    if (descriptor !== undefined) closeSync(descriptor)
  }
}

async function settlesWithin(promise: Promise<void>, timeoutMs: number) {
  return Promise.race([
    promise.then(
      () => true,
      () => true
    ),
    new Promise<false>((resolve) => {
      const timeout = setTimeout(() => resolve(false), timeoutMs)
      timeout.unref()
    }),
  ])
}

async function waitsUntil(predicate: () => boolean, timeoutMs: number) {
  const startedAt = Date.now()
  while (!predicate()) {
    if (Date.now() - startedAt >= timeoutMs) return false
    await new Promise((resolve) => setTimeout(resolve, 10))
  }
  return true
}
