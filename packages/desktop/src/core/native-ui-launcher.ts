import os from 'node:os'

export const NATIVE_UI_BIN_ENV = 'NOOP_NATIVE_UI_BIN'
/** Where native/README.md builds it (CARGO_TARGET_DIR=~/Library/Caches/agent-builds/noop-native/target). */
export const NATIVE_UI_DEFAULT_BIN = '~/Library/Caches/agent-builds/noop-native/target/release/noop_native'
/** The native client exits with this code when the user clicks "Switch to classic UI". */
export const NATIVE_UI_SWITCH_TO_CLASSIC_EXIT_CODE = 75

/** $NOOP_NATIVE_UI_BIN, else the native/README.md build output. */
export function resolveNativeUiBin(env: NodeJS.ProcessEnv = process.env, homePath = os.homedir()) {
  return env[NATIVE_UI_BIN_ENV] || NATIVE_UI_DEFAULT_BIN.replace(/^~/, homePath)
}

/** switch-to-classic: exit 75; closed: exit 0; crashed: any other exit, a signal, or a spawn error. */
export type NativeUiExit = 'switch-to-classic' | 'closed' | 'crashed'

export type NativeUiChild = {
  kill(signal?: NodeJS.Signals): boolean
  once(event: 'exit', listener: (code: number | null) => void): unknown
  once(event: 'error', listener: (error: Error) => void): unknown
}

/** Runs at most one native UI process and reports how it ended. */
export class NativeUiLauncher {
  #child: NativeUiChild | null = null

  constructor(
    private readonly deps: {
      bin: () => string
      exists: (path: string) => boolean
      spawn: (bin: string, args: string[]) => NativeUiChild
      onExit: (exit: NativeUiExit) => void
      /** Electron main's bridge for the child (`--desktop-socket`): started before it, stopped after it. */
      bridge?: { start(): string; stop(): void }
    }
  ) {}

  running() {
    return this.#child !== null
  }

  /**
   * Starts the native client on `socket`, opening `thread` first when given; an error string when
   * the binary is missing.
   */
  start(socket: string, thread?: string): { ok: true } | { ok: false; error: string } {
    if (this.#child) return { ok: true }
    const bin = this.deps.bin()
    if (!this.deps.exists(bin)) {
      return { ok: false, error: 'Native UI binary not found. See native/README.md.' }
    }
    const desktopSocket = this.deps.bridge?.start()
    const args = [
      '--socket',
      socket,
      ...(desktopSocket ? ['--desktop-socket', desktopSocket] : []),
      ...(thread ? ['--thread', thread] : []),
    ]
    const child = this.deps.spawn(bin, args)
    this.#child = child
    const finish = (exit: NativeUiExit) => {
      if (this.#child !== child) return
      this.#child = null
      this.deps.bridge?.stop()
      this.deps.onExit(exit)
    }
    child.once('exit', (code) =>
      finish(
        code === NATIVE_UI_SWITCH_TO_CLASSIC_EXIT_CODE ? 'switch-to-classic' : code === 0 ? 'closed' : 'crashed'
      )
    )
    child.once('error', () => finish('crashed'))
    return { ok: true }
  }

  /** SIGTERMs the running client; its exit is not reported, the caller already knows. */
  stop() {
    const child = this.#child
    if (!child) return
    this.#child = null
    this.deps.bridge?.stop()
    child.kill('SIGTERM')
  }
}
