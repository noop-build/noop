import { BrowserWindow, type WebPreferences } from 'electron'

/**
 * SPIKE: the native UI's right-sidebar Browser tab. GPUI cannot draw Electron's `<webview>`, so
 * main shows a frameless window holding only `BrowserPane` over the tab's body. The native UI
 * sends `desktop:native-browser-dock` over the bridge whenever the tab's screen rectangle,
 * visibility or the native window's activation changes.
 */
export type NativeBrowserDockState = {
  visible: boolean
  /** Screen rectangle (points, top-left origin), as `BrowserWindow.setBounds` takes it. */
  x: number
  y: number
  width: number
  height: number
  /** The native window is the key window. */
  active: boolean
}

export function parseNativeBrowserDockState(input: unknown): NativeBrowserDockState {
  if (typeof input !== 'object' || input === null) throw new Error('Browser dock state is invalid.')
  const state = input as Record<string, unknown>
  for (const key of ['x', 'y', 'width', 'height']) {
    if (typeof state[key] !== 'number' || !Number.isFinite(state[key])) throw new Error('Browser dock state is invalid.')
  }
  if (typeof state.visible !== 'boolean' || typeof state.active !== 'boolean') {
    throw new Error('Browser dock state is invalid.')
  }
  return {
    visible: state.visible,
    x: state.x as number,
    y: state.y as number,
    width: state.width as number,
    height: state.height as number,
    active: state.active,
  }
}

export class NativeBrowserDock {
  #window: BrowserWindow | null = null
  #active = false

  constructor(
    private readonly deps: {
      webPreferences: () => WebPreferences
      backgroundColor: () => string
      /** Webview guards and navigation rules, as the main window gets them. */
      harden: (window: BrowserWindow) => void
      /** Loads the renderer with `?view=browser-dock`. */
      load: (window: BrowserWindow) => Promise<void>
    }
  ) {}

  update(state: NativeBrowserDockState) {
    this.#active = state.active
    if (!state.visible) {
      this.#window?.hide()
      return
    }
    const window = this.#ensure()
    window.setBounds({
      x: Math.round(state.x),
      y: Math.round(state.y),
      width: Math.max(1, Math.round(state.width)),
      height: Math.max(1, Math.round(state.height)),
    })
    this.#raise(window)
    if (!window.isVisible()) window.showInactive()
  }

  destroy() {
    const window = this.#window
    this.#window = null
    if (window && !window.isDestroyed()) window.destroy()
  }

  #ensure() {
    if (this.#window && !this.#window.isDestroyed()) return this.#window
    const window = new BrowserWindow({
      frame: false,
      hasShadow: false,
      // Square, so no corner of the native panel shows through.
      roundedCorners: false,
      resizable: false,
      movable: false,
      minimizable: false,
      maximizable: false,
      fullscreenable: false,
      skipTaskbar: true,
      show: false,
      backgroundColor: this.deps.backgroundColor(),
      webPreferences: this.deps.webPreferences(),
    })
    this.#window = window
    // On every Space, so it is there on whichever one the native window is on; the native UI
    // hides it (`visible: false`) when its own window is not showing.
    window.setVisibleOnAllWorkspaces(true, { visibleOnFullScreen: true, skipTransformProcessType: true })
    window.on('focus', () => this.#raise(window))
    window.on('blur', () => this.#raise(window))
    window.on('closed', () => {
      if (this.#window === window) this.#window = null
    })
    this.deps.harden(window)
    void this.deps.load(window)
    return window
  }

  /** Floats over the native window while either window is key. */
  #raise(window: BrowserWindow) {
    if (window.isDestroyed()) return
    window.setAlwaysOnTop(this.#active || window.isFocused(), 'floating')
  }
}
