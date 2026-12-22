import os from 'node:os'
import {
  DEFAULT_LEFT_SIDEBAR_WIDTH,
  DEFAULT_RIGHT_SIDEBAR_WIDTH,
  MAX_LEFT_SIDEBAR_WIDTH,
  MAX_RIGHT_SIDEBAR_WIDTH,
  MIN_LEFT_SIDEBAR_WIDTH,
  MIN_RIGHT_SIDEBAR_WIDTH,
  parseStoredSidebarWidth,
} from '../shared/sidebar-resize'

export const NATIVE_UI_BIN_ENV = 'NOOP_NATIVE_UI_BIN'
/** Where apps/native/README.md builds it (CARGO_TARGET_DIR=~/Library/Caches/agent-builds/noop-native/target). */
export const NATIVE_UI_DEFAULT_BIN = '~/Library/Caches/agent-builds/noop-native/target/release/noop_native'
/** The native client exits with this code when the user clicks "Switch to classic UI". */
export const NATIVE_UI_SWITCH_TO_CLASSIC_EXIT_CODE = 75

/** $NOOP_NATIVE_UI_BIN, else the apps/native/README.md build output. */
export function resolveNativeUiBin(env: NodeJS.ProcessEnv = process.env, homePath = os.homedir()) {
  return env[NATIVE_UI_BIN_ENV] || NATIVE_UI_DEFAULT_BIN.replace(/^~/, homePath)
}

/**
 * Run in the classic renderer: its selected chat and sidebar layout (DesktopApp.tsx localStorage
 * keys), the open group (`BotSidebar`'s active team row) and whether the right sidebar is open
 * (`data-utility`, React state only).
 */
export const CLASSIC_UI_STATE_SCRIPT = `({
  thread: localStorage.getItem('noop.desktop.selected-thread.v1'),
  group: document.querySelector('[data-team-id][data-active="true"]')?.getAttribute('data-team-id') ?? null,
  leftSidebarWidth: localStorage.getItem('noop.desktop.left-sidebar-width.v1'),
  rightSidebarWidth: localStorage.getItem('noop.desktop.right-sidebar-width.v1'),
  rightSidebarTab: localStorage.getItem('noop.desktop.right-sidebar-tab.v1'),
  rightSidebarOpen: document.querySelector('[data-utility]')?.getAttribute('data-utility') ?? null,
})`

/** What `CLASSIC_UI_STATE_SCRIPT` returns: raw stored values, null when unset. */
export type ClassicUiState = {
  thread: string | null
  group: string | null
  leftSidebarWidth: string | null
  rightSidebarWidth: string | null
  rightSidebarTab: string | null
  rightSidebarOpen: string | null
}

/** The native client's args for `state`, with the renderer's defaults for unset values. */
export function classicUiStateArgs(state: ClassicUiState): string[] {
  const left = parseStoredSidebarWidth(
    state.leftSidebarWidth,
    DEFAULT_LEFT_SIDEBAR_WIDTH,
    MIN_LEFT_SIDEBAR_WIDTH,
    MAX_LEFT_SIDEBAR_WIDTH
  )
  const right = parseStoredSidebarWidth(
    state.rightSidebarWidth,
    DEFAULT_RIGHT_SIDEBAR_WIDTH,
    MIN_RIGHT_SIDEBAR_WIDTH,
    MAX_RIGHT_SIDEBAR_WIDTH
  )
  return [
    ...(state.thread ? ['--thread', state.thread] : []),
    ...(state.group ? ['--group', state.group] : []),
    '--left-sidebar-width',
    String(left),
    '--right-sidebar-width',
    String(right),
    '--right-sidebar-tab',
    state.rightSidebarTab === 'browser' ? 'browser' : 'canvas',
    ...(state.rightSidebarOpen === 'true' || state.rightSidebarOpen === 'false'
      ? ['--right-sidebar-open', state.rightSidebarOpen]
      : []),
  ]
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
   * Starts the native client on `socket`, showing what the classic UI showed (`classic`) when
   * given; an error string when the binary is missing.
   */
  start(socket: string, classic?: ClassicUiState): { ok: true } | { ok: false; error: string } {
    if (this.#child) return { ok: true }
    const bin = this.deps.bin()
    if (!this.deps.exists(bin)) {
      return { ok: false, error: 'Native UI binary not found. See apps/native/README.md.' }
    }
    const desktopSocket = this.deps.bridge?.start()
    const args = [
      '--socket',
      socket,
      ...(desktopSocket ? ['--desktop-socket', desktopSocket] : []),
      ...(classic ? classicUiStateArgs(classic) : []),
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
