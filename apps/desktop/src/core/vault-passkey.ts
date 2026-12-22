import { randomUUID } from 'node:crypto'
import type { Browser, Page } from 'puppeteer-core' with { 'resolution-mode': 'import' }
import type { VaultRequest } from '../shared/vault'
import { normalizeBrowserAutomationInput, redactBrowserText } from './browser-contract'

type SignIn = Extract<VaultRequest, { action: 'passkey' }>
type Action = Extract<VaultRequest, { action: 'browser' }>
type Session = { owner: SignIn; origin: string; browser?: Browser; verifiedPage?: Page }

async function openChrome() {
  // Launch a new temporary profile over a private pipe. Keep Chrome's real OS keychain integration.
  const { launch } = await import('puppeteer-core')
  return launch({
    channel: 'chrome', headless: false, pipe: true, defaultViewport: null,
    ignoreDefaultArgs: true, args: ['--no-first-run', '--no-default-browser-check', 'about:blank'],
  })
}

// Installed before page scripts. Only a native public-key result can signal completion.
// The site's original promise, assertion and credentials stay inside this page.
export function observePasskey(origin: string, signal: string) {
  if (window !== window.top || location.origin !== origin || !window.PublicKeyCredential) return
  const get = CredentialsContainer.prototype.get
  const type = Object.getOwnPropertyDescriptor(Credential.prototype, 'type')!.get!
  const apply = Reflect.apply
  const then = Promise.prototype.then
  const notify = console.debug.bind(console)
  CredentialsContainer.prototype.get = function (options) {
    const result = apply(get, this, [options])
    if (options?.publicKey) {
      apply(then, result, [(credential: Credential | null) => {
        if (credential && apply(type, credential, []) === 'public-key') notify(signal)
      }, (error: DOMException) => {
        if (options.mediation !== 'conditional' && error.name === 'NotAllowedError') notify(signal + ':cancel')
      }])
    }
    return result
  }
}

async function waitForVerification(page: Page, url: string) {
  const origin = new URL(url).origin
  const signal = randomUUID()
  const verified = new Promise<boolean>(resolve => {
    page.once('close', () => resolve(false))
    page.on('console', message => {
      if (message.type() !== 'debug') return
      if (message.text() === signal) resolve(true)
      if (message.text() === signal + ':cancel') resolve(false)
    })
  })
  await page.evaluateOnNewDocument(observePasskey, origin, signal)
  const response = await page.goto(url, { waitUntil: 'domcontentloaded' })
  if (!response?.ok() || new URL(page.url()).origin !== origin) return false
  const timeout = AbortSignal.timeout(180_000)
  const expired = new Promise<boolean>(resolve => timeout.addEventListener('abort', () => resolve(false)))
  if (!await Promise.race([verified, expired])) return false
  // Let the site exchange its assertion and render. Only the site knows whether sign-in succeeded.
  await page.waitForNetworkIdle({ idleTime: 600, timeout: 10_000 })
  return !page.isClosed() && new URL(page.url()).origin === origin
}

// Runs in the target document. Never accept arbitrary JS, return form values or switch origins.
export function passkeyPageAction(origin: string, input: Action['input']) {
  if (location.origin !== origin || window !== window.top) return null
  const blocked = 'input[type=password],input[autocomplete~="one-time-code" i],input[name="otp" i],input[name="totp" i],' +
    'input[autocomplete*="cc-" i],input[name="captcha" i],iframe[title*="captcha" i]'
  if (Array.from(document.querySelectorAll(blocked)).some(node => node.getClientRects().length)) return null
  if (input.operation === 'snapshot') {
    return Array.from(document.querySelectorAll('a,button,input,textarea,select,[role]'))
      .filter(node => node.getClientRects().length).slice(0, 200).map(node => {
        const parts = []
        for (let current: Element | null = node; current; current = current.parentElement) {
          if (current.id) {
            parts.unshift('#' + CSS.escape(current.id))
            break
          }
          const siblings = Array.from(current.parentElement?.children ?? [])
          parts.unshift(current.localName + ':nth-child(' + (siblings.indexOf(current) + 1) + ')')
        }
        return {
          tag: node.localName, selector: parts.join(' > '),
          name: (node.getAttribute('aria-label') || node.textContent || node.getAttribute('placeholder') || '').trim().slice(0, 200),
        }
      })
  }
  const nodes = input.selector ? document.querySelectorAll(input.selector) : [document.body]
  if (nodes.length !== 1) return null
  const node = nodes[0]
  if (!(node instanceof HTMLElement) || !node.getClientRects().length || node.matches(blocked)) return null
  if (input.operation === 'read') return node.innerText.slice(0, 20_000)
  if (input.operation === 'click') {
    node.click()
    return { clicked: true }
  }
  if (input.operation === 'fill' && (node instanceof HTMLTextAreaElement ||
      (node instanceof HTMLInputElement && ['text', 'email', 'tel', 'number', 'url', 'search'].includes(node.type)))) {
    const setter = Object.getOwnPropertyDescriptor(Object.getPrototypeOf(node), 'value')?.set
    if (!setter) return null
    setter.call(node, input.value)
    node.dispatchEvent(new Event('input', { bubbles: true }))
    node.dispatchEvent(new Event('change', { bubbles: true }))
    return { filled: true }
  }
  return null
}

export class VaultPasskeyBrowser {
  #session?: Session

  constructor(private readonly launch = openChrome) {}

  async end(id?: string) {
    const session = this.#session
    if (!session || (id && session.owner.id !== id)) return
    this.#session = undefined
    await session.browser?.close().catch(() => {})
  }

  async signIn(owner: SignIn, url: string) {
    if (this.#session) throw new Error('Close the previous Vault passkey window before starting a new sign-in.')
    const session: Session = { owner, origin: new URL(url).origin }
    this.#session = session
    try {
      const browser = await this.launch()
      session.browser = browser
      if (this.#session !== session) {
        await browser.close()
        throw new Error()
      }
      const [page] = await browser.pages()
      page.once('close', () => { if (this.#session === session) void this.end() })
      if (await waitForVerification(page, url) && this.#session === session) {
        session.verifiedPage = page
        return
      }
    } catch {
      // Do not forward browser errors, URLs or page data to the caller.
    }
    if (this.#session === session) await this.end()
    throw new Error(session.browser
      ? 'Passkey verification did not finish on the saved site. Ask the user to check sign-in. Do not retry.'
      : 'Could not start Google Chrome. System passkeys require an installed Chrome browser.')
  }

  async automate(request: Action) {
    const session = this.#session
    const page = session?.verifiedPage
    if (!page || page.isClosed() || session.owner.id !== request.id || session.owner.threadId !== request.threadId ||
        session.owner.agent.id !== request.agent.id || new URL(page.url()).origin !== session.origin) {
      throw new Error('Use the verified passkey window in the original chat and site.')
    }
    const input = normalizeBrowserAutomationInput(request.input)
    if (input.operation !== 'snapshot' && input.operation !== 'read' && input.operation !== 'click' && input.operation !== 'fill') {
      throw new Error('Unsupported Vault browser operation.')
    }
    const result = await page.evaluate(passkeyPageAction, session.origin, {
      operation: input.operation, selector: ('selector' in input && input.selector) || undefined,
      value: input.operation === 'fill' ? input.value : undefined,
    }).catch(() => null)
    if (result === null || this.#session !== session) throw new Error('Check the passkey window. This page or control is unavailable.')
    return typeof result === 'string' ? { text: redactBrowserText(result, 20_000) } : result
  }
}
