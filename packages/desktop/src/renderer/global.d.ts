import type { NoopDesktopApi } from '../shared/desktop-api'

declare global {
  interface Window {
    noopDesktop: NoopDesktopApi
  }
}

export {}
