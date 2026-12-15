import { isDesktopRendererUrl } from './renderer-protocol'

export function resolveDevelopmentRendererUrl(
  configuredUrl: string | undefined,
  isPackaged: boolean
) {
  if (isPackaged) return undefined
  return configuredUrl?.trim() || undefined
}

export function isTrustedRendererUrl(
  frameUrl: string | undefined,
  _builtRendererHtmlPath: string,
  developmentRendererUrl?: string
) {
  if (!frameUrl) return false

  try {
    const parsedFrameUrl = new URL(frameUrl)
    if (!developmentRendererUrl) return isDesktopRendererUrl(frameUrl)
    return parsedFrameUrl.origin === new URL(developmentRendererUrl).origin
  } catch {
    return false
  }
}
