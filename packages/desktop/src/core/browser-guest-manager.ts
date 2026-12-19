import { randomUUID } from 'node:crypto'
import { mkdirSync } from 'node:fs'
import path from 'node:path'
import type { DownloadItem, Session, WebContents } from 'electron'
import { app, clipboard, shell, webContents } from 'electron'
import { fillVaultPage } from './vault-fill'
import type { VaultFill } from './vault'
import type { VaultRequest } from '../shared/vault'
import type {
  DesktopBrowserDownload,
} from '../shared/desktop-api'
import {
  browserViewport,
  clampBrowserZoom,
  formatBrowserElementContext,
  isAllowedBrowserPartition,
  isAllowedBrowserUrl,
  isLocalCertificateUrl,
  normalizeBrowserAutomationInput,
  normalizeBrowserCookieRecord,
  redactBrowserText,
  validBrowserId,
  validateBrowserAnnotation,
  validateBrowserElementContext,
} from './browser-contract'

export { isAllowedBrowserPartition, isAllowedBrowserUrl }

type RegisteredGuest = {
  ownerId: number
  profileId: string
  contents: WebContents
}

const PAGE_ID = /^[a-zA-Z0-9-]{1,128}$/
const PROFILE_ID = /^[a-zA-Z0-9-]{1,64}$/

export class DesktopBrowserGuestManager {
  private readonly guests = new Map<string, RegisteredGuest>()
  private readonly attachedSessions = new WeakSet<Session>()
  private readonly downloads = new Map<
    string,
    { ownerId: number; item: DownloadItem }
  >()
  private activePageId: string | null = null
  private readonly certificateGrants = new Set<string>()
  private readonly userOnly = new WeakSet<WebContents>()
  private readonly vaultLogins = new WeakMap<WebContents, { origin: string; threadId: string; id: string; agentId: string }>()

  endVaultLogin(id?: string, agentId?: string) {
    for (const { contents } of this.guests.values()) {
      const login = this.vaultLogins.get(contents)
      if (!login || (id && id !== login.id) || (agentId && agentId !== login.agentId)) continue
      this.vaultLogins.delete(contents)
      this.userOnly.add(contents)
    }
  }

  prepareVaultFill(origin: string, request: Extract<VaultRequest, { action: 'fill' }>) {
    const pageId = this.activePageId
    const guest = pageId && this.guests.get(pageId)?.contents
    if (!pageId || !guest || guest.isDestroyed() || this.certificateGrants.has(pageId) ||
        !guest.getURL() || new URL(guest.getURL()).origin !== origin) {
      throw new Error('Open the specified HTTPS site in the active Noop Browser tab before filling.')
    }
    if (this.userOnly.has(guest)) throw new Error('This Vault tab is under user control.')
    const previous = this.vaultLogins.get(guest)
    if (previous && previous.threadId !== request.threadId) throw new Error('This Vault tab belongs to another chat.')
    const url = guest.getURL()
    return async (values: VaultFill, issueTotp?: () => Promise<string>) => {
      if (this.userOnly.has(guest) || this.vaultLogins.get(guest) !== previous ||
          this.activePageId !== pageId || this.guests.get(pageId)?.contents !== guest ||
          this.certificateGrants.has(pageId) || guest.isDestroyed() || guest.getURL() !== url) {
        throw new Error('The active page changed. No details were filled.')
      }
      // Block agent input and screenshots before putting credentials into the DOM.
      this.userOnly.add(guest)
      if (values.kind === 'login') {
        this.vaultLogins.set(guest, { origin, threadId: request.threadId, id: request.id, agentId: request.agent.id })
      }
      const session = this.vaultLogins.get(guest)
      await fillVaultPage(guest, origin, values, issueTotp && (async () => {
        const target = guest.getURL()
        const check = () => {
          if (guest.isDestroyed() || this.activePageId !== pageId || this.guests.get(pageId)?.contents !== guest ||
              this.certificateGrants.has(pageId) || this.vaultLogins.get(guest) !== session ||
              guest.getURL() !== target || new URL(target).origin !== origin) {
            throw new Error('The sign-in page changed. No code was entered.')
          }
        }
        check()
        const code = await issueTotp()
        check()
        return code
      }))
      if (values.kind === 'login' && this.vaultLogins.has(guest)) this.userOnly.delete(guest)
    }
  }

  register(
    owner: WebContents,
    input: { pageId: unknown; webContentsId: unknown; profileId: unknown }
  ) {
    const pageId = validId(input.pageId, PAGE_ID, 'browser page')
    const profileId = validId(input.profileId, PROFILE_ID, 'browser profile')
    if (!Number.isInteger(input.webContentsId)) {
      throw new Error('Browser guest id is invalid.')
    }
    const guest = webContents.fromId(input.webContentsId as number)
    if (!guest || guest.isDestroyed() || guest.hostWebContents?.id !== owner.id) {
      throw new Error('Browser guest does not belong to this Desktop window.')
    }
    const existing = this.guests.get(pageId)
    if (
      existing &&
      !existing.contents.isDestroyed() &&
      existing.contents.id !== guest.id
    ) {
      throw new Error('Browser page is already registered.')
    }
    this.guests.set(pageId, { ownerId: owner.id, profileId, contents: guest })
    this.activePageId ??= pageId
    this.attachDownloads(guest.session)
    guest.once('destroyed', () => {
      if (this.guests.get(pageId)?.contents.id === guest.id) {
        this.guests.delete(pageId)
      }
    })
  }

  unregister(owner: WebContents, pageIdValue: unknown) {
    const pageId = validId(pageIdValue, PAGE_ID, 'browser page')
    const guest = this.guests.get(pageId)
    if (!guest) {
      this.certificateGrants.delete(pageId)
      if (this.activePageId === pageId) this.activePageId = null
      return
    }
    if (guest.ownerId !== owner.id) {
      throw new Error('Browser page does not belong to this Desktop window.')
    }
    this.guests.delete(pageId)
    this.certificateGrants.delete(pageId)
    if (this.activePageId === pageId) this.activePageId = null
  }

  setActive(owner: WebContents, pageIdValue: unknown) {
    const pageId = validId(pageIdValue, PAGE_ID, 'browser page')
    this.requireOwned(owner, pageId)
    this.activePageId = pageId
  }

  async automate(input: unknown, threadId: string | null, request?: Extract<VaultRequest, { action: 'browser' }>) {
    const automation = normalizeBrowserAutomationInput(input)
    const pageId = this.activePageId
    const registered = pageId && this.guests.get(pageId)
    if (!pageId || !registered || registered.contents.isDestroyed()) {
      throw new Error('No active Desktop browser page is available.')
    }
    const guest = registered.contents
    if (this.userOnly.has(guest)) {
      throw new Error('This Vault tab is under user control. Open another tab to resume automation.')
    }
    const login = this.vaultLogins.get(guest)
    if (request && (!login || login.id !== request.id || login.agentId !== request.agent.id)) {
      throw new Error('Return to the active Noop Browser tab signed in with this login.')
    }
    if (login) {
      if (login.threadId !== threadId || new URL(guest.getURL()).origin !== login.origin || this.certificateGrants.has(pageId)) {
        throw new Error('This sign-in is limited to its original chat and HTTPS site.')
      }
      const ready = await guest.executeJavaScriptInIsolatedWorld(1001, [{
        code: `!Array.from(document.querySelectorAll('input[autocomplete~="one-time-code" i],input[name="otp" i],input[name="totp" i],input[name="captcha" i],iframe[title*="captcha challenge" i]')).some(node => node.getClientRects().length)`,
      }]).catch(() => false)
      if (this.userOnly.has(guest) || this.activePageId !== pageId || this.vaultLogins.get(guest) !== login) {
        throw new Error('The active Vault tab changed.')
      }
      if (ready !== true) {
        throw new Error('Wait for the user to finish verification in Noop Browser. Do not enter codes or retry sign-in.')
      }
    }
    // WebContents can defer script execution across a navigation. Check again in the target document.
    const evaluate = (code: string) => guest.executeJavaScript(login
      ? `if (location.origin !== ${JSON.stringify(login.origin)}) throw new Error("The signed-in page changed."); ${code}`
      : code, true)
    if (automation.operation === 'navigate') {
      if (login && new URL(automation.url).origin !== login.origin) throw new Error('This sign-in is limited to the saved site.')
      await guest.loadURL(automation.url)
      return { url: guest.getURL() }
    }
    if (automation.operation === 'snapshot') {
      return await evaluate(`(() => Array.from(document.querySelectorAll('a,button,input,textarea,select,[role]')).slice(0,200).map((node, index) => ({ index, tag: node.tagName.toLowerCase(), role: node.getAttribute('role'), name: (node.getAttribute('aria-label') || node.textContent || node.getAttribute('placeholder') || '').trim().slice(0,200), selector: node.id ? '#' + CSS.escape(node.id) : node.tagName.toLowerCase() + ':nth-of-type(' + (Array.from(node.parentElement?.children || []).filter(item => item.tagName === node.tagName).indexOf(node) + 1) + ')' })))()`)
    }
    if (automation.operation === 'click') {
      const clicked = await evaluate(`(() => { const node = document.querySelector(${JSON.stringify(automation.selector)}); if (!(node instanceof HTMLElement)) return false; node.click(); return true })()`)
      if (!clicked) throw new Error('Browser click target was not found.')
      return { clicked: true }
    }
    if (automation.operation === 'fill') {
      const filled = await evaluate(`(() => { const node = document.querySelector(${JSON.stringify(automation.selector)}); if (!(node instanceof HTMLInputElement || node instanceof HTMLTextAreaElement)) return false; const setter = Object.getOwnPropertyDescriptor(Object.getPrototypeOf(node), 'value')?.set; setter?.call(node, ${JSON.stringify(automation.value)}); node.dispatchEvent(new Event('input', { bubbles: true })); node.dispatchEvent(new Event('change', { bubbles: true })); return true })()`)
      if (!filled) throw new Error('Browser fill target was not found.')
      return { filled: true }
    }
    if (automation.operation === 'keyboard') {
      guest.sendInputEvent({ type: 'keyDown', keyCode: automation.key })
      guest.sendInputEvent({ type: 'keyUp', keyCode: automation.key })
      return { key: automation.key }
    }
    if (automation.operation === 'scroll') {
      await evaluate(
        `window.scrollBy(${automation.x}, ${automation.y})`
      )
      return { x: automation.x, y: automation.y }
    }
    if (automation.operation === 'read') {
      const text = await evaluate(`(() => { const node = ${automation.selector ? `document.querySelector(${JSON.stringify(automation.selector)})` : 'document.body'}; return node?.textContent || '' })()`)
      return { text: redactBrowserText(text, 20_000) }
    }
    if (automation.operation === 'screenshot') {
      const image = await guest.capturePage()
      const png = image.toPNG()
      if (png.byteLength > 8 * 1024 * 1024) throw new Error('Browser screenshot exceeds 8 MiB.')
      return { dataUrl: `data:image/png;base64,${png.toString('base64')}` }
    }
  }

  allowLocalCertificate(
    owner: WebContents,
    input: { pageId?: unknown; url?: unknown }
  ) {
    const pageId = validId(input.pageId, PAGE_ID, 'browser page')
    this.requireOwned(owner, pageId)
    if (typeof input.url !== 'string' || !isLocalCertificateUrl(input.url)) {
      throw new Error('Only a local HTTPS certificate can be trusted.')
    }
    this.certificateGrants.add(pageId)
  }

  shouldAllowCertificate(contents: WebContents, url: string) {
    if (!isLocalCertificateUrl(url)) return false
    const registration = [...this.guests.entries()].find(
      ([, guest]) => guest.contents.id === contents.id
    )
    return Boolean(registration && this.certificateGrants.has(registration[0]))
  }

  async selectElement(owner: WebContents, pageIdValue: unknown) {
    const guest = this.requireOwned(
      owner,
      validId(pageIdValue, PAGE_ID, 'browser page')
    )
    const raw = await guest.contents.executeJavaScript(
      pickerScript('annotate'),
      true
    )
    return raw === null ? null : validateBrowserElementContext(raw)
  }

  async grabElement(owner: WebContents, pageIdValue: unknown) {
    const guest = this.requireOwned(
      owner,
      validId(pageIdValue, PAGE_ID, 'browser page')
    )
    const raw = await guest.contents.executeJavaScript(pickerScript('grab'), true)
    if (raw === null) return null
    if (
      !isRecord(raw) ||
      (raw.action !== 'copy' &&
        raw.action !== 'screenshot' &&
        raw.action !== 'menu')
    ) {
      throw new Error('Browser Grab result is invalid.')
    }
    return {
      action: raw.action,
      element: validateBrowserElementContext(raw.element),
    }
  }

  async cancelPicker(owner: WebContents, pageIdValue: unknown) {
    const guest = this.requireOwned(
      owner,
      validId(pageIdValue, PAGE_ID, 'browser page')
    ).contents
    await guest.executeJavaScript(
      `globalThis.__noopCancelBrowserPicker?.()`,
      true
    )
  }

  async copyElement(
    owner: WebContents,
    input: { pageId?: unknown; element?: unknown; kind?: unknown }
  ) {
    const guest = this.requireOwned(
      owner,
      validId(input.pageId, PAGE_ID, 'browser page')
    ).contents
    const element = validateBrowserElementContext(input.element)
    if (input.kind === 'content') {
      clipboard.writeText(formatBrowserElementContext(element))
      return
    }
    if (input.kind === 'screenshot') {
      const image = await guest.capturePage({
        x: Math.max(0, Math.floor(element.rect.x)),
        y: Math.max(0, Math.floor(element.rect.y)),
        width: Math.max(1, Math.ceil(element.rect.width)),
        height: Math.max(1, Math.ceil(element.rect.height)),
      })
      const png = image.toPNG()
      if (png.byteLength > 2 * 1024 * 1024) {
        throw new Error('Browser element screenshot exceeds 2 MiB.')
      }
      clipboard.writeImage(image)
      return
    }
    throw new Error('Browser Grab copy action is invalid.')
  }

  async capturePage(owner: WebContents, pageIdValue: unknown) {
    const guest = this.requireOwned(
      owner,
      validId(pageIdValue, PAGE_ID, 'browser page')
    ).contents
    const image = await guest.capturePage()
    const png = image.toPNG()
    if (png.byteLength > 8 * 1024 * 1024) {
      throw new Error('Browser screenshot exceeds 8 MiB.')
    }
    return `data:image/png;base64,${png.toString('base64')}`
  }

  async showAnnotationMarker(
    owner: WebContents,
    input: { pageId?: unknown; annotation?: unknown }
  ) {
    const pageId = validId(input.pageId, PAGE_ID, 'browser page')
    const guest = this.requireOwned(owner, pageId)
    const annotation = validateBrowserAnnotation(input.annotation)
    await guest.contents.executeJavaScript(
      `(${installMarker.toString()})(${JSON.stringify({
        id: annotation.id,
        number: annotation.number,
        selector: annotation.element.selector,
      })})`,
      true
    )
  }

  async clearAnnotationMarkers(owner: WebContents, pageIdValue: unknown) {
    const guest = this.requireOwned(
      owner,
      validId(pageIdValue, PAGE_ID, 'browser page')
    )
    await guest.contents.executeJavaScript(
      `document.querySelectorAll('[data-noop-browser-marker]').forEach((node) => node.remove())`,
      true
    )
  }

  async navigate(
    owner: WebContents,
    input: { pageId?: unknown; url?: unknown }
  ) {
    const guest = this.requireOwned(
      owner,
      validId(input.pageId, PAGE_ID, 'browser page')
    )
    if (typeof input.url !== 'string' || !isAllowedBrowserUrl(input.url)) {
      throw new Error('Browser navigation URL is invalid.')
    }
    await guest.contents.loadURL(input.url)
  }

  async history(
    owner: WebContents,
    input: { pageId?: unknown; action?: unknown }
  ) {
    const guest = this.requireOwned(
      owner,
      validId(input.pageId, PAGE_ID, 'browser page')
    ).contents
    if (input.action === 'back') {
      await settleActiveNavigation(guest)
      const index = guest.navigationHistory.getActiveIndex()
      if (index > 0) guest.navigationHistory.goToIndex(index - 1)
      return
    }
    if (input.action === 'forward') {
      await settleActiveNavigation(guest)
      const index = guest.navigationHistory.getActiveIndex()
      if (index + 1 < guest.navigationHistory.length()) {
        guest.navigationHistory.goToIndex(index + 1)
      }
      return
    }
    if (input.action === 'reload') {
      guest.reload()
      return
    }
    if (input.action === 'stop') {
      guest.stop()
      return
    }
    throw new Error('Browser history action is invalid.')
  }

  async find(
    owner: WebContents,
    input: {
      pageId?: unknown
      text?: unknown
      forward?: unknown
      findNext?: unknown
    }
  ) {
    const guest = this.requireOwned(
      owner,
      validId(input.pageId, PAGE_ID, 'browser page')
    ).contents
    const text = bounded(input.text, 500)
    if (!text) {
      guest.stopFindInPage('clearSelection')
      return { matches: 0, activeMatch: 0 }
    }
    guest.findInPage(text, {
      forward: input.forward !== false,
      findNext: input.findNext === true,
    })
    const matches = await guest.executeJavaScript(
      `(() => {
        const text = (document.body?.innerText || '').toLocaleLowerCase();
        const query = ${JSON.stringify(text.toLocaleLowerCase())};
        if (!query) return 0;
        let count = 0;
        let offset = 0;
        while ((offset = text.indexOf(query, offset)) >= 0 && count < 10000) {
          count += 1;
          offset += Math.max(1, query.length);
        }
        return count;
      })()`,
      true
    )
    const count =
      typeof matches === 'number' && Number.isSafeInteger(matches)
        ? Math.max(0, matches)
        : 0
    return { matches: count, activeMatch: count > 0 ? 1 : 0 }
  }

  async setViewport(
    owner: WebContents,
    input: { pageId?: unknown; viewportId?: unknown }
  ) {
    const guest = this.requireOwned(
      owner,
      validId(input.pageId, PAGE_ID, 'browser page')
    ).contents
    const viewport = browserViewport(input.viewportId)
    if (!guest.debugger.isAttached()) guest.debugger.attach('1.3')
    if (viewport.width === null || viewport.height === null) {
      await guest.debugger.sendCommand('Emulation.clearDeviceMetricsOverride')
    } else {
      await guest.debugger.sendCommand('Emulation.setDeviceMetricsOverride', {
        width: viewport.width,
        height: viewport.height,
        deviceScaleFactor: viewport.mobile ? 3 : 1,
        mobile: viewport.mobile,
      })
    }
    return viewport
  }

  setZoomFactor(owner: WebContents, pageIdValue: unknown, factorValue: unknown) {
    const guest = this.requireOwned(
      owner,
      validId(pageIdValue, PAGE_ID, 'browser page')
    ).contents
    const factor = clampBrowserZoom(factorValue)
    guest.setZoomFactor(factor)
    return factor
  }

  openDevTools(owner: WebContents, pageIdValue: unknown) {
    this.requireOwned(
      owner,
      validId(pageIdValue, PAGE_ID, 'browser page')
    ).contents.openDevTools({ mode: 'detach' })
  }

  async openExternal(owner: WebContents, pageIdValue: unknown) {
    const url = this.requireOwned(
      owner,
      validId(pageIdValue, PAGE_ID, 'browser page')
    ).contents.getURL()
    if (!isAllowedBrowserUrl(url) || url === 'about:blank') {
      throw new Error('Browser external URL is invalid.')
    }
    await shell.openExternal(url)
  }

  async importCookies(
    owner: WebContents,
    pageIdValue: unknown,
    records: unknown
  ) {
    const guest = this.requireOwned(
      owner,
      validId(pageIdValue, PAGE_ID, 'browser page')
    ).contents
    if (!Array.isArray(records) || records.length > 2_000) {
      throw new Error('Browser cookie import is invalid.')
    }
    let imported = 0
    let rejected = 0
    for (const record of records) {
      try {
        const cookie = normalizeBrowserCookieRecord(record)
        if (!cookie) throw new Error('invalid cookie')
        await guest.session.cookies.set(cookie)
        imported += 1
      } catch {
        rejected += 1
      }
    }
    return { imported, rejected }
  }

  async downloadAction(
    owner: WebContents,
    input: { downloadId?: unknown; action?: unknown }
  ) {
    const id = validId(input.downloadId, PAGE_ID, 'download')
    const download = this.downloads.get(id)
    if (!download || download.ownerId !== owner.id) {
      throw new Error('Browser download does not belong to this Desktop window.')
    }
    if (input.action === 'cancel') {
      download.item.cancel()
      return
    }
    if (input.action === 'dismiss') {
      this.downloads.delete(id)
      return
    }
    const savePath = download.item.getSavePath()
    if (download.item.getState() !== 'completed' || !savePath) {
      throw new Error('Browser download is not complete.')
    }
    if (input.action === 'open') {
      const error = await shell.openPath(savePath)
      if (error) throw new Error('Browser download could not be opened.')
      return
    }
    if (input.action === 'reveal') {
      shell.showItemInFolder(savePath)
      return
    }
    throw new Error('Browser download action is invalid.')
  }

  disposeOwner(ownerId: number) {
    for (const [pageId, guest] of this.guests) {
      if (guest.ownerId === ownerId) {
        this.guests.delete(pageId)
        this.certificateGrants.delete(pageId)
        if (this.activePageId === pageId) this.activePageId = null
      }
    }
    for (const [downloadId, download] of this.downloads) {
      if (download.ownerId === ownerId) {
        if (download.item.getState() === 'progressing') download.item.cancel()
        this.downloads.delete(downloadId)
      }
    }
  }

  private requireOwned(owner: WebContents, pageId: string) {
    const guest = this.guests.get(pageId)
    if (
      !guest ||
      guest.ownerId !== owner.id ||
      guest.contents.isDestroyed() ||
      guest.contents.hostWebContents?.id !== owner.id
    ) {
      throw new Error('Browser page does not belong to this Desktop window.')
    }
    return guest
  }

  private attachDownloads(browserSession: Session) {
    if (this.attachedSessions.has(browserSession)) return
    this.attachedSessions.add(browserSession)
    browserSession.on('will-download', (_event, item, source) => {
      const registration = [...this.guests.entries()].find(
        ([, guest]) => guest.contents.id === source.id
      )
      if (!registration) {
        item.cancel()
        return
      }
      const [pageId, guest] = registration
      const id = randomUUID()
      const downloadDirectory = path.join(app.getPath('userData'), 'downloads')
      mkdirSync(downloadDirectory, { recursive: true, mode: 0o700 })
      item.setSavePath(
        path.join(
          downloadDirectory,
          `${id}-${path.basename(item.getFilename()).slice(0, 180) || 'download'}`
        )
      )
      this.downloads.set(id, { ownerId: guest.ownerId, item })
      const publish = (state?: DesktopBrowserDownload['state']) => {
        if (!this.downloads.has(id)) return
        const target = webContents.fromId(guest.ownerId)
        if (!target || target.isDestroyed()) return
        const itemState = state ?? item.getState()
        target.send('desktop:browser-download', {
          id,
          pageId,
          fileName: bounded(item.getFilename(), 255),
          state:
            itemState === 'completed' ||
            itemState === 'cancelled' ||
            itemState === 'interrupted'
              ? itemState
              : 'progressing',
          receivedBytes: Math.max(0, item.getReceivedBytes()),
          totalBytes: Math.max(0, item.getTotalBytes()),
        } satisfies DesktopBrowserDownload)
      }
      item.on('updated', (_event, state) => publish(state))
      item.once('done', (_event, state) => publish(state))
      publish('progressing')
    })
  }
}

async function settleActiveNavigation(guest: WebContents) {
  if (!guest.isLoading()) return
  guest.stop()
  await new Promise<void>((resolve) => setTimeout(resolve, 0))
}

function validId(value: unknown, pattern: RegExp, label: string) {
  return validBrowserId(value, pattern, label)
}

function bounded(value: unknown, max: number) {
  if (typeof value !== 'string') return ''
  return value.slice(0, max)
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

function installMarker(input: { id: string; number: number; selector: string }) {
  const existing = document.querySelector(
    `[data-noop-browser-marker="${input.id}"]`
  )
  existing?.remove()
  const target = document.querySelector(input.selector)
  if (!(target instanceof HTMLElement)) return false
  const host = document.createElement('div')
  host.dataset.noopBrowserMarker = input.id
  host.setAttribute('role', 'img')
  host.setAttribute('aria-label', `Annotation ${input.number}`)
  host.style.cssText =
    'position:fixed;z-index:2147483001;width:28px;height:28px;pointer-events:none;'
  const root = host.attachShadow({ mode: 'closed' })
  const marker = document.createElement('span')
  marker.setAttribute('role', 'img')
  marker.setAttribute('aria-label', `Annotation ${input.number}`)
  marker.textContent = String(input.number)
  marker.style.cssText =
    'display:grid;place-items:center;width:24px;height:24px;border-radius:999px;background:#7c3aed;color:white;border:2px solid white;box-shadow:0 2px 8px #0008;font:700 12px system-ui;'
  root.append(marker)
  document.documentElement.append(host)
  const update = () => {
    if (!target.isConnected) {
      host.remove()
      return
    }
    const rect = target.getBoundingClientRect()
    host.style.left = `${Math.max(0, rect.right - 12)}px`
    host.style.top = `${Math.max(0, rect.top - 12)}px`
  }
  update()
  window.addEventListener('scroll', update, true)
  window.addEventListener('resize', update)
  return true
}

const ELEMENT_PICKER_SCRIPT = `(${function selectElement() {
  return new Promise((resolve) => {
    const mode: string = '__NOOP_PICKER_MODE__'
    document.querySelector('[data-noop-browser-picker]')?.remove()
    const host = document.createElement('div')
    host.dataset.noopBrowserPicker = 'true'
    host.style.cssText = 'position:fixed;inset:0;z-index:2147483000;pointer-events:none;'
    const root = host.attachShadow({ mode: 'closed' })
    const box = document.createElement('div')
    const label = document.createElement('div')
    box.style.cssText = 'position:fixed;border:2px solid #7c3aed;background:#7c3aed20;pointer-events:none;transition:all 40ms linear;'
    label.style.cssText = 'position:fixed;padding:3px 6px;border-radius:4px;background:#7c3aed;color:white;font:600 11px system-ui;pointer-events:none;'
    root.append(box, label)
    document.documentElement.append(host)
    let selected: HTMLElement | null = null
    const cleanup = () => {
      window.removeEventListener('pointermove', move, true)
      window.removeEventListener('click', click, true)
      window.removeEventListener('contextmenu', contextmenu, true)
      window.removeEventListener('keydown', keydown, true)
      host.remove()
      delete (
        globalThis as typeof globalThis & {
          __noopCancelBrowserPicker?: () => void
        }
      ).__noopCancelBrowserPicker
    }
    const move = (event: PointerEvent) => {
      const target = document.elementFromPoint(event.clientX, event.clientY)
      if (!(target instanceof HTMLElement) || target === host) return
      selected = target
      const rect = target.getBoundingClientRect()
      box.style.left = `${rect.left}px`
      box.style.top = `${rect.top}px`
      box.style.width = `${rect.width}px`
      box.style.height = `${rect.height}px`
      label.textContent = target.tagName.toLowerCase()
      label.style.left = `${Math.max(0, rect.left)}px`
      label.style.top = `${Math.max(0, rect.top - 24)}px`
    }
    const finish = (
      action: 'copy' | 'screenshot' | 'menu',
      event: MouseEvent | KeyboardEvent
    ) => {
      if (!(selected instanceof HTMLElement)) return
      event.preventDefault()
      event.stopImmediatePropagation()
      const value = contextFor(selected)
      cleanup()
      resolve(mode === 'grab' ? { action, element: value } : value)
    }
    const click = (event: MouseEvent) => {
      finish('copy', event)
    }
    const contextmenu = (event: MouseEvent) => {
      if (mode !== 'grab') return
      finish('menu', event)
    }
    const keydown = (event: KeyboardEvent) => {
      if (event.key === 'Escape') {
        event.preventDefault()
        cleanup()
        resolve(null)
        return
      }
      if (mode === 'grab' && event.key.toLowerCase() === 'c') {
        finish('copy', event)
      }
      if (mode === 'grab' && event.key.toLowerCase() === 's') {
        finish('screenshot', event)
      }
    }
    window.addEventListener('pointermove', move, true)
    window.addEventListener('click', click, true)
    window.addEventListener('contextmenu', contextmenu, true)
    window.addEventListener('keydown', keydown, true)
    ;(
      globalThis as typeof globalThis & {
        __noopCancelBrowserPicker?: () => void
      }
    ).__noopCancelBrowserPicker = () => {
      cleanup()
      resolve(null)
    }

    function contextFor(target: HTMLElement) {
      const rect = target.getBoundingClientRect()
      const style = getComputedStyle(target)
      const selector = stableSelector(target)
      const clone = target.cloneNode(true)
      if (clone instanceof HTMLElement) {
        clone.querySelectorAll('script').forEach((node) => node.remove())
        for (const element of [clone, ...clone.querySelectorAll('*')]) {
          for (const attribute of [...element.attributes]) {
            if (/^on/i.test(attribute.name) || attribute.name === 'value') {
              element.removeAttribute(attribute.name)
            }
          }
        }
      }
      const attributes = Object.fromEntries(
        [...target.attributes]
          .filter((item) => /^(id|class|name|type|role|href|src|alt|title|placeholder|for|action|method|aria-[\\w-]+)$/i.test(item.name))
          .map((item) => [item.name, item.value])
      )
      return {
        pageUrl: location.href,
        pageTitle: document.title,
        tag: target.tagName,
        selector,
        domPath: domPath(target),
        classes: [...target.classList],
        attributes,
        role: target.getAttribute('role'),
        accessibleName: target.getAttribute('aria-label') || target.getAttribute('title') || target.innerText?.trim() || null,
        text: target.innerText?.trim() || target.textContent?.trim() || '',
        html: clone instanceof HTMLElement ? clone.outerHTML : '',
        rect: { x: rect.x, y: rect.y, width: rect.width, height: rect.height },
        pageRect: { x: rect.x + scrollX, y: rect.y + scrollY, width: rect.width, height: rect.height },
        fixed: style.position === 'fixed' || style.position === 'sticky',
        styles: Object.fromEntries(['display','position','color','background-color','font-family','font-size','font-weight','line-height','margin','padding','border','border-radius','width','height','align-items','justify-content','z-index'].map((name) => [name, style.getPropertyValue(name)])),
        source: target.dataset.sourceFile || null,
      }
    }
    function stableSelector(target: HTMLElement) {
      if (target.id) return `#${CSS.escape(target.id)}`
      const testId = target.getAttribute('data-testid')
      if (testId) return `[data-testid="${CSS.escape(testId)}"]`
      const parts = []
      let current: HTMLElement | null = target
      while (current && current !== document.documentElement && parts.length < 8) {
        const tagName = current.tagName
        let part = tagName.toLowerCase()
        const siblings = current.parentElement
          ? [...current.parentElement.children].filter(
              (item) => item.tagName === tagName
            )
          : []
        if (siblings.length > 1) part += `:nth-of-type(${siblings.indexOf(current) + 1})`
        parts.unshift(part)
        current = current.parentElement
      }
      return parts.join(' > ')
    }
    function domPath(target: HTMLElement) {
      const parts = []
      let current: HTMLElement | null = target
      while (current && parts.length < 12) {
        parts.unshift(current.tagName.toLowerCase())
        current = current.parentElement
      }
      return parts.join(' > ')
    }
  })
}.toString()})()`

function pickerScript(mode: 'annotate' | 'grab') {
  return ELEMENT_PICKER_SCRIPT.replace('__NOOP_PICKER_MODE__', mode)
}
