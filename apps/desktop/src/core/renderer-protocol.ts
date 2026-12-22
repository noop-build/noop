import path from 'node:path'

export const DESKTOP_RENDERER_PROTOCOL = 'noop-desktop'
export const DESKTOP_RENDERER_HOST = 'app'
export const DESKTOP_RENDERER_ORIGIN = `${DESKTOP_RENDERER_PROTOCOL}://${DESKTOP_RENDERER_HOST}`
export const DESKTOP_RENDERER_BASE_URL = `${DESKTOP_RENDERER_ORIGIN}/`

export type RendererProtocolResolution =
  | {
      ok: true
      filePath: string
      spaFallback: boolean
    }
  | {
      ok: false
      reason: 'invalid-origin' | 'invalid-path'
    }

export function isDesktopRendererUrl(url: string | undefined) {
  if (!url) return false

  try {
    const parsed = new URL(url)
    return (
      parsed.protocol === `${DESKTOP_RENDERER_PROTOCOL}:` &&
      parsed.hostname === DESKTOP_RENDERER_HOST &&
      parsed.port === '' &&
      parsed.username === '' &&
      parsed.password === ''
    )
  } catch {
    return false
  }
}

function decodeRendererPathname(pathname: string) {
  try {
    return decodeURIComponent(pathname)
  } catch {
    return null
  }
}

function isSafeRelativeRendererPath(decodedPathname: string) {
  if (decodedPathname.includes('\0') || decodedPathname.includes('\\')) {
    return false
  }

  return decodedPathname.split('/').every((segment) => segment !== '..')
}

function getRawRendererPathname(requestUrl: string) {
  const afterScheme = requestUrl.slice(`${DESKTOP_RENDERER_PROTOCOL}://`.length)
  const pathStart = afterScheme.search(/[/?#]/)
  if (pathStart === -1) return '/'

  const pathWithRest = afterScheme.slice(pathStart)
  if (pathWithRest.startsWith('?') || pathWithRest.startsWith('#')) return '/'

  const pathEnd = pathWithRest.search(/[?#]/)
  return pathEnd === -1 ? pathWithRest : pathWithRest.slice(0, pathEnd)
}

export function resolveRendererProtocolFilePath(
  requestUrl: string,
  rendererRoot: string
): RendererProtocolResolution {
  if (!isDesktopRendererUrl(requestUrl)) {
    return { ok: false, reason: 'invalid-origin' }
  }

  const decodedPathname = decodeRendererPathname(
    getRawRendererPathname(requestUrl)
  )
  if (!decodedPathname || !isSafeRelativeRendererPath(decodedPathname)) {
    return { ok: false, reason: 'invalid-path' }
  }

  const normalizedRoot = path.resolve(rendererRoot)
  const indexPath = path.join(normalizedRoot, 'index.html')
  const relativePath = decodedPathname.replace(/^\/+/, '')

  if (relativePath === '' || relativePath === 'index.html') {
    return {
      ok: true,
      filePath: indexPath,
      spaFallback: relativePath === '',
    }
  }

  if (path.extname(relativePath) === '') {
    return {
      ok: true,
      filePath: indexPath,
      spaFallback: true,
    }
  }

  const filePath = path.resolve(normalizedRoot, relativePath)
  if (
    filePath !== normalizedRoot &&
    !filePath.startsWith(`${normalizedRoot}${path.sep}`)
  ) {
    return { ok: false, reason: 'invalid-path' }
  }

  return {
    ok: true,
    filePath,
    spaFallback: false,
  }
}
