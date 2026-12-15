import { spawn, type ChildProcessWithoutNullStreams } from 'node:child_process'
import { OpenCodeDriverError } from './errors.js'

export class OpenCodeProcessSupervisor {
  readonly child: ChildProcessWithoutNullStreams
  readonly generation: number
  readonly #ownsProcessGroup: boolean
  readonly #exit: Promise<void>
  readonly #stderrLimitBytes: number
  #stderrTail = Buffer.alloc(0)
  #exited = false

  constructor(options: {
    binaryPath: string
    environment: NodeJS.ProcessEnv
    generation: number
    stderrLimitBytes: number
  }) {
    this.generation = options.generation
    this.#stderrLimitBytes = options.stderrLimitBytes
    this.#ownsProcessGroup = process.platform !== 'win32'
    this.child = spawn(options.binaryPath, ['acp'], {
      detached: this.#ownsProcessGroup,
      env: options.environment,
      stdio: ['pipe', 'pipe', 'pipe'],
      windowsHide: true,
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

  get processId() {
    if (this.child.pid === undefined) {
      throw new OpenCodeDriverError(
        'driver_process_exited',
        'OpenCode ACP process did not receive a PID.'
      )
    }
    return this.child.pid
  }

  stderrTail() {
    return this.#stderrTail.toString('utf8')
  }

  async stop(timeoutMs: number) {
    if (!this.#exited) {
      this.child.stdin.end()
      if (!(await settlesWithin(this.#exit, timeoutMs))) {
        this.#signal('SIGTERM')
        if (!(await settlesWithin(this.#exit, Math.min(1_000, timeoutMs)))) {
          this.#signal('SIGKILL')
          await settlesWithin(this.#exit, Math.min(1_000, timeoutMs))
        }
      }
    }
  }

  #signal(signal: NodeJS.Signals) {
    try {
      if (this.#ownsProcessGroup) process.kill(-this.processId, signal)
      else this.child.kill(signal)
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== 'ESRCH') throw error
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

async function settlesWithin(promise: Promise<void>, timeoutMs: number) {
  return Promise.race([
    promise.then(
      () => true,
      () => true
    ),
    new Promise<false>((resolve) => {
      const timer = setTimeout(() => resolve(false), timeoutMs)
      timer.unref()
    }),
  ])
}
