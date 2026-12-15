import type {
  AppUpdater,
  ProgressInfo,
  UpdateDownloadedEvent,
  UpdateInfo,
} from 'electron-updater'
import type { DesktopUpdateStatus } from '../shared/desktop-api'

export type DesktopUpdateEvent =
  | { type: 'check-started' }
  | { type: 'check-completed' }
  | { type: 'update-available'; version: string }
  | { type: 'download-started' }
  | { type: 'download-progress'; percent: number }
  | { type: 'update-downloaded'; version: string }
  | { type: 'install-started' }
  | {
      type: 'failed'
      operation: 'check' | 'download' | 'install'
    }

const PUBLIC_UPDATE_ERRORS = {
  check: 'Update check failed. Try again later.',
  download: 'Update download failed. Try again later.',
  install: 'Update installation could not start. Try again later.',
} as const

function normalizedVersion(version: string) {
  const value = version.trim()
  if (!value || value.length > 64) {
    throw new Error('Updater returned an invalid version.')
  }
  return value
}

function normalizedPercent(percent: number) {
  if (!Number.isFinite(percent)) return 0
  return Math.min(100, Math.max(0, percent))
}

export function initialDesktopUpdateStatus(
  enabled: boolean
): DesktopUpdateStatus {
  return {
    phase: enabled ? 'idle' : 'disabled',
    version: null,
    percent: null,
    message: null,
  }
}

export function reduceDesktopUpdateStatus(
  current: DesktopUpdateStatus,
  event: DesktopUpdateEvent
): DesktopUpdateStatus {
  if (current.phase === 'disabled') return current

  switch (event.type) {
    case 'check-started':
      return {
        phase: 'checking',
        version: null,
        percent: null,
        message: null,
      }
    case 'check-completed':
      if (current.phase !== 'checking') return current
      return initialDesktopUpdateStatus(true)
    case 'update-available':
      return {
        phase: 'available',
        version: normalizedVersion(event.version),
        percent: null,
        message: null,
      }
    case 'download-started':
      if (current.phase !== 'available') {
        throw new Error('Update download requires an available update.')
      }
      return {
        phase: 'downloading',
        version: current.version,
        percent: 0,
        message: null,
      }
    case 'download-progress':
      if (current.phase !== 'downloading') return current
      return {
        ...current,
        percent: normalizedPercent(event.percent),
      }
    case 'update-downloaded':
      if (current.phase !== 'downloading') return current
      return {
        phase: 'ready',
        version: normalizedVersion(event.version),
        percent: 100,
        message: null,
      }
    case 'install-started':
      if (current.phase !== 'ready') {
        throw new Error('Update installation requires a downloaded update.')
      }
      return {
        ...current,
        phase: 'installing',
      }
    case 'failed':
      return {
        phase: 'error',
        version: current.version,
        percent: null,
        message: PUBLIC_UPDATE_ERRORS[event.operation],
      }
  }
}

type DesktopUpdaterControllerOptions = {
  enabled: boolean
  updater: AppUpdater
  drainRuntime: () => Promise<void>
  markInstallQuit: () => void
  // Unsigned macOS builds cannot install updates, so download opens this instead.
  openDownloadPage?: () => Promise<void>
  initialCheckDelayMs?: number
  checkIntervalMs?: number
}

export type DesktopUpdaterController = {
  start: () => void
  stop: () => void
  status: () => DesktopUpdateStatus
  onStatusChange: (
    listener: (status: DesktopUpdateStatus) => void
  ) => () => void
  check: () => Promise<DesktopUpdateStatus>
  download: () => Promise<DesktopUpdateStatus>
  install: () => Promise<DesktopUpdateStatus>
}

export function resolveDesktopTestUpdateFeedUrl(
  env: NodeJS.ProcessEnv = process.env
): string | null {
  const candidate = env.NOOP_DESKTOP_UPDATE_FEED_URL?.trim()
  if (env.TEST_MANAGED_RUNTIME !== 'true' || !candidate) return null

  let url: URL
  try {
    url = new URL(candidate)
  } catch {
    throw new Error('Desktop test update feed URL is invalid.')
  }
  if (
    !['http:', 'https:'].includes(url.protocol) ||
    !['127.0.0.1', '::1', 'localhost'].includes(url.hostname)
  ) {
    throw new Error('Desktop test update feed must use a loopback HTTP URL.')
  }
  return url.toString()
}

export function createDesktopUpdaterController(
  options: DesktopUpdaterControllerOptions
): DesktopUpdaterController {
  const initialCheckDelayMs = options.initialCheckDelayMs ?? 30_000
  const checkIntervalMs = options.checkIntervalMs ?? 6 * 60 * 60_000
  let state = initialDesktopUpdateStatus(options.enabled)
  let started = false
  let checkTimer: NodeJS.Timeout | null = null
  let checkInterval: NodeJS.Timeout | null = null
  let checkPromise: Promise<DesktopUpdateStatus> | null = null
  let downloadPromise: Promise<DesktopUpdateStatus> | null = null
  let installPromise: Promise<DesktopUpdateStatus> | null = null
  let activeOperation: 'check' | 'download' | 'install' = 'check'
  const listeners = new Set<(status: DesktopUpdateStatus) => void>()

  const publish = (event: DesktopUpdateEvent) => {
    state = reduceDesktopUpdateStatus(state, event)
    for (const listener of listeners) listener(state)
    return state
  }
  const onChecking = () => {
    activeOperation = 'check'
    if (state.phase !== 'checking') publish({ type: 'check-started' })
  }
  const onUpdateAvailable = (info: UpdateInfo) => {
    publish({ type: 'update-available', version: info.version })
  }
  const onUpdateNotAvailable = () => {
    publish({ type: 'check-completed' })
  }
  const onDownloadProgress = (info: ProgressInfo) => {
    publish({ type: 'download-progress', percent: info.percent })
  }
  const onUpdateDownloaded = (info: UpdateDownloadedEvent) => {
    publish({ type: 'update-downloaded', version: info.version })
  }
  const onError = () => {
    publish({ type: 'failed', operation: activeOperation })
  }

  const check = async () => {
    if (!options.enabled) return state
    if (
      state.phase === 'downloading' ||
      state.phase === 'ready' ||
      state.phase === 'installing'
    ) {
      return state
    }
    if (checkPromise) return checkPromise

    activeOperation = 'check'
    publish({ type: 'check-started' })
    const current = options.updater
      .checkForUpdates()
      .then(() => {
        if (state.phase === 'checking') publish({ type: 'check-completed' })
        return state
      })
      .catch(() => publish({ type: 'failed', operation: 'check' }))
      .finally(() => {
        if (checkPromise === current) checkPromise = null
      })
    checkPromise = current
    return current
  }

  const download = async () => {
    if (!options.enabled) return state
    if (options.openDownloadPage) {
      await options.openDownloadPage()
      return state
    }
    if (downloadPromise) return downloadPromise

    activeOperation = 'download'
    publish({ type: 'download-started' })
    const version = state.version
    const current = options.updater
      .downloadUpdate()
      .then(() => {
        if (state.phase === 'downloading' && version) {
          publish({ type: 'update-downloaded', version })
        }
        return state
      })
      .catch(() => publish({ type: 'failed', operation: 'download' }))
      .finally(() => {
        if (downloadPromise === current) downloadPromise = null
      })
    downloadPromise = current
    return current
  }

  const install = async () => {
    if (!options.enabled) return state
    if (installPromise) return installPromise

    activeOperation = 'install'
    publish({ type: 'install-started' })
    const current = options
      .drainRuntime()
      .then(() => {
        options.markInstallQuit()
        options.updater.quitAndInstall(false, true)
        return state
      })
      .catch(() => publish({ type: 'failed', operation: 'install' }))
      .finally(() => {
        if (installPromise === current) installPromise = null
      })
    installPromise = current
    return current
  }

  const start = () => {
    if (started || !options.enabled) return
    started = true
    options.updater.autoDownload = false
    options.updater.autoInstallOnAppQuit = false
    options.updater.autoRunAppAfterInstall = true
    options.updater.allowPrerelease = false
    options.updater.allowDowngrade = false
    options.updater.disableWebInstaller = true
    options.updater.logger = null
    options.updater.on('checking-for-update', onChecking)
    options.updater.on('update-available', onUpdateAvailable)
    options.updater.on('update-not-available', onUpdateNotAvailable)
    options.updater.on('download-progress', onDownloadProgress)
    options.updater.on('update-downloaded', onUpdateDownloaded)
    options.updater.on('error', onError)

    checkTimer = setTimeout(() => void check(), initialCheckDelayMs)
    checkTimer.unref()
    checkInterval = setInterval(() => void check(), checkIntervalMs)
    checkInterval.unref()
  }

  const stop = () => {
    if (checkTimer) clearTimeout(checkTimer)
    if (checkInterval) clearInterval(checkInterval)
    checkTimer = null
    checkInterval = null
    if (!started) return
    started = false
    options.updater.removeListener('checking-for-update', onChecking)
    options.updater.removeListener('update-available', onUpdateAvailable)
    options.updater.removeListener('update-not-available', onUpdateNotAvailable)
    options.updater.removeListener('download-progress', onDownloadProgress)
    options.updater.removeListener('update-downloaded', onUpdateDownloaded)
    options.updater.removeListener('error', onError)
  }

  return {
    start,
    stop,
    status: () => state,
    onStatusChange(listener) {
      listeners.add(listener)
      return () => listeners.delete(listener)
    },
    check,
    download,
    install,
  }
}
