export const DESKTOP_E2E_BACKGROUND_ARG = '--noop-e2e-background'

export function resolveDesktopWindowPresentation(
  options: {
    argv?: string[]
    platform?: NodeJS.Platform
  } = {}
) {
  const argv = options.argv ?? process.argv
  const platform = options.platform ?? process.platform
  const background = argv.includes(DESKTOP_E2E_BACKGROUND_ARG)

  return {
    background,
    showOnCreate: !background,
    macActivationPolicy:
      background && platform === 'darwin'
        ? ('accessory' as const)
        : null,
  }
}
