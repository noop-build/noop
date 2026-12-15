import type {
  DesktopBrowserAnnotation,
  DesktopBrowserAutomationInput,
  DesktopBrowserElementContext,
  DesktopBrowserRect,
  DesktopBrowserViewport,
} from '../shared/desktop-api'

const PAGE_ID = /^[a-zA-Z0-9-]{1,128}$/
const SAFE_ATTRIBUTE =
  /^(?:id|class|name|type|role|href|src|alt|title|placeholder|for|action|method|aria-[\w-]+)$/i
const URL_ATTRIBUTE = /^(?:href|src|action)$/i
const SECRET =
  /(?:bearer\s+|api[_-]?key|access[_-]?token|refresh[_-]?token|password|secret)/i

const VIEWPORTS: Record<DesktopBrowserViewport['id'], DesktopBrowserViewport> = {
  default: {
    id: 'default',
    label: 'Default',
    width: null,
    height: null,
    mobile: false,
  },
  mobile: {
    id: 'mobile',
    label: 'Mobile',
    width: 390,
    height: 844,
    mobile: true,
  },
  tablet: {
    id: 'tablet',
    label: 'Tablet',
    width: 768,
    height: 1024,
    mobile: true,
  },
  laptop: {
    id: 'laptop',
    label: 'Laptop',
    width: 1366,
    height: 768,
    mobile: false,
  },
  desktop: {
    id: 'desktop',
    label: 'Desktop',
    width: 1920,
    height: 1080,
    mobile: false,
  },
}

export function isAllowedBrowserUrl(value: string) {
  try {
    const url = new URL(value)
    return (
      url.href === 'about:blank' ||
      url.protocol === 'http:' ||
      url.protocol === 'https:'
    )
  } catch {
    return false
  }
}

export function isAllowedBrowserPartition(value: string) {
  return /^persist:noop-browser-[a-zA-Z0-9-]{1,64}$/.test(value)
}

export function isLocalCertificateUrl(value: string) {
  try {
    const url = new URL(value)
    return (
      url.protocol === 'https:' &&
      (url.hostname === 'localhost' ||
        url.hostname === '127.0.0.1' ||
        url.hostname === '[::1]')
    )
  } catch {
    return false
  }
}

export function validateBrowserElementContext(
  value: unknown
): DesktopBrowserElementContext {
  if (!isRecord(value)) throw new Error('Browser element context is invalid.')
  const attributes: Record<string, string> = {}
  if (isRecord(value.attributes)) {
    for (const [name, raw] of Object.entries(value.attributes)) {
      if (!SAFE_ATTRIBUTE.test(name) || typeof raw !== 'string') continue
      attributes[name.slice(0, 80)] = URL_ATTRIBUTE.test(name)
        ? sanitizeUrlAttribute(raw)
        : redact(bounded(raw, 500))
    }
  }
  const styles: Record<string, string> = {}
  if (isRecord(value.styles)) {
    for (const [name, raw] of Object.entries(value.styles).slice(0, 32)) {
      if (typeof raw === 'string') styles[bounded(name, 80)] = bounded(raw, 160)
    }
  }
  return {
    pageUrl: cleanPageUrl(value.pageUrl),
    pageTitle: redact(bounded(value.pageTitle, 200)),
    capturedAt: new Date().toISOString(),
    tag: bounded(value.tag, 80).toLowerCase(),
    selector: bounded(value.selector, 700),
    domPath: bounded(value.domPath, 900),
    classes: Array.isArray(value.classes)
      ? value.classes
          .filter((item): item is string => typeof item === 'string')
          .slice(0, 20)
          .map((item) => bounded(item, 120))
      : [],
    attributes,
    role: optionalBounded(value.role, 120),
    accessibleName: optionalBounded(value.accessibleName, 200),
    text: redact(bounded(value.text, 200)),
    html: sanitizeHtml(bounded(value.html, 4_096)),
    rect: validateRect(value.rect),
    pageRect: validateRect(value.pageRect),
    fixed: value.fixed === true,
    styles,
    source: optionalBounded(value.source, 500),
  }
}

export function validateBrowserAnnotation(
  value: unknown
): DesktopBrowserAnnotation {
  if (!isRecord(value)) throw new Error('Browser annotation is invalid.')
  const intent = value.intent === 'question' ? 'question' : 'change'
  const priority = value.priority === 'normal' ? 'normal' : 'important'
  const number = Number(value.number)
  if (!Number.isInteger(number) || number < 1 || number > 20) {
    throw new Error('Browser annotation number is invalid.')
  }
  return {
    id: validBrowserId(value.id, PAGE_ID, 'annotation'),
    number,
    intent,
    priority,
    comment: redact(bounded(value.comment, 2_000)),
    element: validateBrowserElementContext(value.element),
  }
}

type BrowserCookieRecord = {
  url: string
  name: string
  value: string
  domain?: string
  path?: string
  secure: boolean
  httpOnly: boolean
  expirationDate?: number
  sameSite?: 'no_restriction' | 'lax' | 'strict' | 'unspecified'
}

export function normalizeBrowserCookieRecord(
  value: unknown
): BrowserCookieRecord | null {
  if (!isRecord(value)) return null
  const url = bounded(value.url, 2_048)
  const name = bounded(value.name, 256)
  if (!isAllowedBrowserUrl(url) || url === 'about:blank' || !name) return null
  const sameSite: BrowserCookieRecord['sameSite'] =
    value.sameSite === 'no_restriction' ||
    value.sameSite === 'lax' ||
    value.sameSite === 'strict' ||
    value.sameSite === 'unspecified'
      ? value.sameSite
      : undefined
  return {
    url,
    name,
    value: bounded(value.value, 4_096),
    ...(typeof value.domain === 'string'
      ? { domain: bounded(value.domain, 255) }
      : {}),
    ...(typeof value.path === 'string'
      ? { path: bounded(value.path, 1_024) }
      : {}),
    secure: value.secure === true,
    httpOnly: value.httpOnly === true,
    ...(typeof value.expirationDate === 'number' &&
    Number.isFinite(value.expirationDate)
      ? { expirationDate: value.expirationDate }
      : {}),
    ...(sameSite ? { sameSite } : {}),
  }
}

export function normalizeBrowserAutomationInput(
  input: unknown
): DesktopBrowserAutomationInput {
  if (!isRecord(input) || typeof input.operation !== 'string') {
    throw new Error('Browser automation input is invalid.')
  }
  if (input.operation === 'snapshot' || input.operation === 'screenshot') {
    return { operation: input.operation }
  }
  if (input.operation === 'navigate') {
    const url = bounded(input.url, 4_096)
    if (!isAllowedBrowserUrl(url)) {
      throw new Error('Browser automation URL is invalid.')
    }
    return { operation: 'navigate', url }
  }
  const selector = optionalBounded(input.selector, 700)
  if (input.operation === 'click') {
    if (!selector) throw new Error('Browser click requires a selector.')
    return { operation: 'click', selector }
  }
  if (input.operation === 'fill') {
    if (!selector) throw new Error('Browser fill requires a selector.')
    return {
      operation: 'fill',
      selector,
      value: bounded(input.value, 10_000),
    }
  }
  if (input.operation === 'keyboard') {
    const key = bounded(input.key, 80)
    if (!key) throw new Error('Browser keyboard operation requires a key.')
    return { operation: 'keyboard', key }
  }
  if (input.operation === 'scroll') {
    return {
      operation: 'scroll',
      x: finiteCoordinate(input.x),
      y: finiteCoordinate(input.y),
    }
  }
  if (input.operation === 'read') {
    return { operation: 'read', selector }
  }
  throw new Error(
    `Unsupported browser automation operation ${input.operation}.`
  )
}

export function browserViewport(value: unknown) {
  const viewport =
    typeof value === 'string'
      ? VIEWPORTS[value as DesktopBrowserViewport['id']]
      : undefined
  if (!viewport) throw new Error('Browser viewport is invalid.')
  return viewport
}

export function clampBrowserZoom(value: unknown) {
  if (typeof value !== 'number' || !Number.isFinite(value)) {
    throw new Error('Browser zoom factor is invalid.')
  }
  return Math.min(2, Math.max(0.5, value))
}

export function formatBrowserElementContext(
  element: DesktopBrowserElementContext
) {
  return [
    '## Desktop Browser Element',
    '',
    `Page: ${element.pageUrl}`,
    `Element: <${element.tag}>${element.accessibleName ? ` “${element.accessibleName}”` : ''}`,
    `Selector: ${element.selector}`,
    ...(element.source ? [`Source: ${element.source}`] : []),
    '',
    '```html',
    element.html,
    '```',
    '',
    '```json',
    JSON.stringify(
      {
        role: element.role,
        text: element.text,
        attributes: element.attributes,
        rect: element.rect,
        fixed: element.fixed,
        styles: element.styles,
      },
      null,
      2
    ),
    '```',
  ].join('\n')
}

export function validBrowserId(value: unknown, pattern: RegExp, label: string) {
  if (typeof value !== 'string' || !pattern.test(value)) {
    throw new Error(`Desktop ${label} id is invalid.`)
  }
  return value
}

export function redactBrowserText(value: unknown, max: number) {
  return redact(bounded(value, max))
}

function validateRect(value: unknown): DesktopBrowserRect {
  if (!isRecord(value)) throw new Error('Browser element rectangle is invalid.')
  const number = (item: unknown) => {
    if (typeof item !== 'number' || !Number.isFinite(item)) {
      throw new Error('Browser element rectangle is invalid.')
    }
    return Math.max(-100_000, Math.min(100_000, item))
  }
  return {
    x: number(value.x),
    y: number(value.y),
    width: Math.max(0, number(value.width)),
    height: Math.max(0, number(value.height)),
  }
}

function cleanPageUrl(value: unknown) {
  const input = bounded(value, 2_048)
  if (!isAllowedBrowserUrl(input)) throw new Error('Browser page URL is invalid.')
  if (input === 'about:blank') return input
  const url = new URL(input)
  url.search = ''
  url.hash = ''
  return url.toString()
}

function sanitizeUrlAttribute(value: string) {
  const input = bounded(value, 500)
  try {
    const url = new URL(input, 'https://noop.invalid')
    url.search = ''
    url.hash = ''
    if (url.origin === 'https://noop.invalid') {
      return `${url.pathname}${url.hash}`
    }
    return url.toString()
  } catch {
    return redact(input)
  }
}

function bounded(value: unknown, max: number) {
  return typeof value === 'string' ? value.slice(0, max) : ''
}

function optionalBounded(value: unknown, max: number) {
  if (typeof value !== 'string' || value.length === 0) return null
  return redact(value.slice(0, max))
}

function finiteCoordinate(value: unknown) {
  return typeof value === 'number' && Number.isFinite(value)
    ? Math.min(100_000, Math.max(-100_000, value))
    : 0
}

function redact(value: string) {
  return SECRET.test(value) ? '[redacted]' : value
}

function sanitizeHtml(value: string) {
  return redact(
    value
      .replace(/<script\b[^>]*>[\s\S]*?<\/script>/gi, '')
      .replace(/\s+on[\w-]+\s*=\s*(?:"[^"]*"|'[^']*'|[^\s>]+)/gi, '')
      .replace(/\s+value\s*=\s*(?:"[^"]*"|'[^']*'|[^\s>]+)/gi, '')
  )
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}
