export const DESKTOP_APP_SCHEME = 'noop-desktop'

export function isDesktopDeepLink(candidate: string): boolean {
  return candidate.startsWith(`${DESKTOP_APP_SCHEME}://`)
}

export function findDesktopDeepLink(argv: readonly string[]): string | null {
  const match = argv.find((arg) => isDesktopDeepLink(arg))
  return match || null
}
