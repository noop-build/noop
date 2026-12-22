import { createHash, randomUUID } from 'node:crypto'
import { readFile } from 'node:fs/promises'
import path from 'node:path'
import { isDeepStrictEqual } from 'node:util'
import { isFileMissing, writePrivate, type SafeStorage } from './account-registry-store'
import { createSerialQueue } from './bots/fs-utils'
import { requestVaultApi, validateVaultApiCall } from './vault-api'
import { parseVaultTotp } from './vault-totp'
import {
  CONTACT_FIELDS, vaultApiOrigin, vaultWebsite, type ContactField, type VaultAddress, type VaultApproval, type VaultCard, type VaultDraft, type VaultItem, type VaultRequest,
} from '../shared/vault'

type Entry = { item: VaultItem; secret?: string; totp?: string }
type FillRequest = Extract<VaultRequest, { action: 'fill' }>
export type VaultFill =
  | { kind: 'login'; username: string; password: string }
  | { kind: 'payment'; number: string; expiry: string }

type VaultAccess = {
  confirm(message: string, detail: string, allowAlways: boolean): Promise<VaultApproval>
  prepareFill(origin: string, request: FillRequest): (values: VaultFill, issueTotp?: () => Promise<string>) => Promise<void>
  passkey?(request: Extract<VaultRequest, { action: 'passkey' }>, url: string): Promise<void>
  passkeyBrowser?(request: Extract<VaultRequest, { action: 'browser' }>): Promise<unknown>
  browser?(request: Extract<VaultRequest, { action: 'browser' }>): Promise<unknown>
}

function text(value: unknown, limit = 200) {
  if (value === undefined) return ''
  if (typeof value !== 'string' || value.length > limit || value.includes('\0')) {
    throw new Error('Invalid or oversized Vault field.')
  }
  return value.trim()
}

function remember(choice: VaultApproval | undefined) {
  if (choice !== 'once' && choice !== 'always') throw new Error('Choose how to allow this request.')
  return choice === 'always'
}

type Contact = Extract<VaultItem, { kind: 'contact' }>

/** The value an agent receives for a field: the primary entry first, then the others. */
function contactValue(item: Contact, field: ContactField) {
  if (field === 'email') return [item.email, ...item.otherEmails ?? []].join(', ')
  if (field === 'phone') return [item.phone, ...item.otherPhones ?? []].join(', ')
  return item[field]
}

function contactValues(item: Contact, fields: ContactField[]) {
  if (!fields.length || fields.some(field => !CONTACT_FIELDS.includes(field) || !item[field])) {
    throw new Error('Enter the requested contact fields.')
  }
  return Object.fromEntries(fields.map(field => [field, contactValue(item, field)]))
}

/** Undefined keeps the saved entries, so drafts that only know the primary value do not drop them. */
function contactList(values: unknown, previous: string[] | undefined, limit: number) {
  if (values === undefined) return previous ?? []
  if (!Array.isArray(values) || values.length > 10) throw new Error('Add at most 10 entries.')
  return values.map(value => text(value, limit)).filter(Boolean)
}

function cardBrand(number: string) {
  if (/^4/.test(number)) return 'Visa'
  if (/^(5[1-5]|2(22[1-9]|2[3-9]\d|[3-6]\d\d|7[01]\d|720))/.test(number)) return 'Mastercard'
  if (/^3[47]/.test(number)) return 'Amex'
  if (/^(6011|65|64[4-9])/.test(number)) return 'Discover'
}

function entryFor(draft: VaultDraft, previous?: Entry): Entry {
  if (previous && previous.item.kind !== draft.kind) throw new Error('Cannot change an item’s type.')
  // Only keep grants from the encrypted entry. Settings drafts cannot grant access.
  const old = previous?.item
  const id = old?.id ?? randomUUID()
  const hint = text(draft.hint, 500)
  const label = text(draft.label)
  if (!label) throw new Error('Give the item a name.')
  const base = { id, label, hint }
  if (draft.kind === 'passkey') {
    const url = vaultWebsite(text(draft.signInUrl, 2048))
    if (url.search || url.hash) throw new Error('Use a stable HTTPS sign-in URL without a query or fragment.')
    return { item: { ...base, kind: 'passkey', origin: url.origin, signInUrl: url.href } }
  }
  if (draft.kind === 'contact') {
    const oldContact = old?.kind === 'contact' ? old : undefined
    const name = text(draft.name)
    let email = text(draft.email, 320)
    let phone = text(draft.phone)
    const otherEmails = contactList(draft.otherEmails, oldContact?.otherEmails, 320)
    const otherPhones = contactList(draft.otherPhones, oldContact?.otherPhones, 200)
    if (!email) email = otherEmails.shift() ?? ''
    if (!phone) phone = otherPhones.shift() ?? ''
    let address = text(draft.address, 1000)
    let addressParts: VaultAddress | undefined
    if (draft.addressParts) {
      const { line1, line2, city, region, postalCode, country } = draft.addressParts
      addressParts = {
        line1: text(line1), line2: text(line2), city: text(city), region: text(region), postalCode: text(postalCode), country: text(country),
      }
      address = Object.values(addressParts).filter(Boolean).join(', ')
      if (!address) addressParts = undefined
    } else if (oldContact?.addressParts && oldContact.address === address) {
      addressParts = oldContact.addressParts
    }
    if (!name && !email && !phone && !address) throw new Error('Enter at least one contact detail.')
    const item: Contact = { ...base, kind: 'contact', name, email, phone, address }
    if (addressParts) item.addressParts = addressParts
    if (otherEmails.length) item.otherEmails = otherEmails
    if (otherPhones.length) item.otherPhones = otherPhones
    if (oldContact?.allowedAgents) {
      item.allowedAgents = oldContact.allowedAgents.flatMap(agent => {
        const fields = agent.fields?.filter(field => item[field] && contactValue(item, field) === contactValue(oldContact, field))
        return fields?.length ? [{ ...agent, fields }] : []
      })
    }
    return { item }
  }
  // Never trim a password or substitute a mask for the stored value.
  const secret = draft.secret || previous?.secret
  if (typeof secret !== 'string' || !secret || secret.length > 16384 || secret.includes('\0')) {
    throw new Error('Enter a valid password, card number or secret value.')
  }
  switch (draft.kind) {
    case 'login': {
      const { origin } = vaultWebsite(text(draft.origin, 2048))
      const username = text(draft.username, 320)
      if (!username) throw new Error('Enter a username or email.')
      if (old?.kind === 'login' && old.origin !== origin && !draft.secret) {
        throw new Error('Enter the password again for the new website.')
      }
      const unchanged = old?.kind === 'login' && old.origin === origin && old.username === username && previous?.secret === secret
      if (previous?.totp && old?.kind === 'login' && (old.origin !== origin || old.username !== username)
          && !draft.totp && !draft.removeTotp) {
        throw new Error('Remove or re-enter the TOTP setup key for the new account.')
      }
      const setup = draft.removeTotp ? undefined : draft.totp || previous?.totp
      const otp = setup ? parseVaultTotp(setup) : undefined
      const totp = otp?.toString()
      if (otp) {
        const seed = otp.secret.base32
        if ([label, hint, origin].some(value => value.replace(/[\s-]/g, '').toUpperCase().includes(seed))) {
          throw new Error('Keep the TOTP setup key out of fields shared with agents.')
        }
      }
      return {
        item: {
          ...base, kind: 'login', origin, username, allowedAgents: unchanged ? old.allowedAgents : undefined,
          hasTotp: !!totp, totpAllowedAgents: unchanged && totp && totp === previous?.totp ? old.totpAllowedAgents : undefined,
        },
        secret, totp,
      }
    }
    case 'payment': {
      const number = secret.replace(/[ -]/g, '')
      const expiry = text(draft.expiry)
      if (!/^\d{12,19}$/.test(number)) throw new Error('Enter a card number with 12 to 19 digits.')
      if (!/^(0[1-9]|1[0-2])\/\d{2}$/.test(expiry)) throw new Error('Use MM/YY for the expiration date.')
      const brand = cardBrand(number)
      return { item: { ...base, kind: 'payment', last4: number.slice(-4), expiry, ...brand && { brand } }, secret: number }
    }
    case 'env': {
      if (!/^[A-Za-z_][A-Za-z0-9_]*$/.test(label)) throw new Error('Enter a valid environment variable name.')
      const site = text(draft.origin, 2048)
      if ([label, hint, site].some(value => value.includes(secret))) {
        throw new Error('Keep the secret value out of fields shared with agents.')
      }
      if (!site) return { item: { ...base, kind: 'env' }, secret }
      const origin = vaultApiOrigin(site)
      const auth = draft.auth ?? 'bearer'
      if (auth !== 'bearer' && auth !== 'x-api-key') throw new Error('Choose a supported API authentication method.')
      if (!/^[\x21-\x7e]+$/.test(secret)) throw new Error('API keys must contain only visible ASCII characters without spaces.')
      const allowedAgents = old?.kind === 'env' && old.origin === origin && old.auth === auth && previous?.secret === secret
        ? old.allowedAgents : undefined
      return { item: { ...base, kind: 'env', origin, auth, allowedAgents }, secret }
    }
    default:
      throw new Error('Unknown Vault item type.')
  }
}

/** Search only data explicitly shared with agents, including when matching a query. */
function searchable({ item }: Entry) {
  const { id, kind, label, hint } = item
  const summary = { id, kind, label, hint }
  switch (item.kind) {
    case 'login': return { ...summary, origin: item.origin, hasTotp: !!item.hasTotp }
    case 'passkey': return { ...summary, origin: item.origin }
    case 'payment': return { ...summary, last4: item.last4 }
    case 'contact': return { ...summary, fields: CONTACT_FIELDS.filter(field => item[field]) }
    case 'env': return item.origin ? { ...summary, origin: item.origin, auth: item.auth } : summary
  }
}

/** Only Desktop main owns the encrypted file. The daemon never gets the stored entries. */
export class VaultStore {
  readonly #serial = createSerialQueue()
  // Card state belongs to this Desktop session. A proposal is not a saved item or a grant.
  readonly #cards = new Map<string, VaultCard>()
  readonly #waiting = new Map<string, { finish(entry?: Entry): void; login?: Entry }>()
  onCardsChanged?: (cards: VaultCard[]) => void

  constructor(
    private readonly directory: string,
    private readonly storage: SafeStorage,
    private readonly userId: () => string | undefined,
  ) {}

  #file() {
    const user = this.userId()
    const owner = user ? createHash('sha256').update(user).digest('hex') : 'local'
    return path.join(this.directory, `vault.${owner}.v1.enc`)
  }

  async #read(file: string): Promise<Entry[]> {
    if (!this.storage.isEncryptionAvailable() ||
        (process.platform === 'linux' && this.storage.getSelectedStorageBackend?.() === 'basic_text')) {
      throw new Error('Secure storage is unavailable. Unlock your system keyring to use Vault.')
    }
    let bytes
    try {
      bytes = await readFile(file)
    } catch (error) {
      if (isFileMissing(error)) return []
      throw error
    }
    try {
      const entries: Entry[] = JSON.parse(this.storage.decryptString(bytes))
      if (Array.isArray(entries)) {
        for (const { item } of entries) {
          // Permission to fill a password alone never authorizes submitting it.
          if (item.kind === 'login' && item.allowedAgents) {
            item.allowedAgents = item.allowedAgents.filter(grant => grant.signIn === true)
          }
        }
        return entries
      }
    } catch {
      // Decryption and JSON errors must never include stored values.
    }
    throw new Error('Unable to unlock this Vault.')
  }

  async list() {
    return (await this.#read(this.#file())).map(entry => entry.item)
  }

  /** Settings only. A copied value never crosses renderer IPC or the agent bridge. */
  async copyEnv(id: string, copy: (value: string) => void) {
    const file = this.#file()
    const entry = (await this.#read(file)).find(entry => entry.item.id === id)
    if (file !== this.#file() || entry?.item.kind !== 'env' || !entry.secret) throw new Error('Env secret not found.')
    copy(entry.secret)
  }

  cards() {
    return [...this.#cards.values()]
  }

  #show(card: VaultCard, login?: Entry) {
    this.#cards.set(card.id, card)
    // Register before notifying the UI. Never hold the write queue while the user decides.
    const pending = card.waitForSave ? new Promise<Entry | undefined>(finish => this.#waiting.set(card.id, { finish, login })) : undefined
    this.onCardsChanged?.(this.cards())
    return pending
  }

  clearCards() {
    for (const { finish } of this.#waiting.values()) finish()
    this.#waiting.clear()
    this.#cards.clear()
    this.onCardsChanged?.([])
  }

  cancelWaits(threadId?: string, turnId?: string) {
    for (const id of this.#waiting.keys()) {
      const card = this.#cards.get(id)
      if (threadId && card?.threadId !== threadId) continue
      if (turnId && card?.turnId !== turnId) continue
      this.#settleCard(id)
    }
  }

  #settleCard(id: string, entry?: Entry) {
    const card = this.#cards.get(id)
    if (card?.status !== 'pending') return
    if (!entry) this.#cards.delete(id)
    else this.#cards.set(id, { ...card, status: 'saved', api: undefined, name: undefined, email: undefined, label: '' })
    this.#waiting.get(id)?.finish(entry)
    this.#waiting.delete(id)
    this.onCardsChanged?.(this.cards())
  }

  dismissCard(id: string) {
    return this.#serial(async () => this.#settleCard(id))
  }

  async save(draft: VaultDraft, cardId?: string) {
    let created: Entry | undefined
    const login = cardId === undefined ? undefined : this.#waiting.get(cardId)?.login
    const items = await this.#change(login?.item.id ?? draft.id, previous => {
      const card = cardId === undefined ? undefined : this.#cards.get(cardId)
      if (cardId !== undefined && (card?.status !== 'pending' || card.kind !== draft.kind || draft.id !== undefined)) {
        throw new Error('This Save to Vault card is no longer available.')
      }
      if (draft.apiApproval !== undefined && !card?.api) throw new Error('API approval requires a pending API key request.')
      if (draft.contactApproval !== undefined && !card?.contactFields) throw new Error('No pending contact request.')
      if (draft.loginApproval !== undefined && (!card?.loginOrigin || card.totpOnly)) throw new Error('No pending password request.')
      if (draft.totpApproval !== undefined && (!card?.loginOrigin || !draft.totp)) throw new Error('No pending TOTP setup.')
      if (login) {
        // A verification challenge can only add a seed to the unchanged login that opened it.
        if (login.item.kind !== 'login' || login.totp || !draft.totp || JSON.stringify(login) !== JSON.stringify(previous)) {
          throw new Error('The login changed or the TOTP setup key is missing.')
        }
        draft = { ...login.item, totp: draft.totp, totpApproval: draft.totpApproval }
      }
      const entry = entryFor(draft, previous)
      if (card?.api && entry.item.kind === 'env') {
        if (!entry.item.origin) throw new Error('Enter the trusted API origin for this request.')
        if (remember(draft.apiApproval)) entry.item.allowedAgents = [card.agent]
      } else if (card?.contactFields && entry.item.kind === 'contact') {
        contactValues(entry.item, card.contactFields)
        if (remember(draft.contactApproval)) entry.item.allowedAgents = [{ ...card.agent, fields: card.contactFields }]
      } else if (card?.loginOrigin && entry.item.kind === 'login') {
        if (entry.item.origin !== card.loginOrigin) throw new Error('The site must match the requested sign-in.')
        if (!login) {
          entry.item.id = card.id
          if (remember(draft.loginApproval)) entry.item.allowedAgents = [{ ...card.agent, signIn: true }]
        }
        if (entry.totp && remember(draft.totpApproval)) entry.item.totpAllowedAgents = [card.agent]
      }
      created = entry
      return entry
    })
    // Only the original waiting call gets this entry, after the encrypted write succeeds.
    if (cardId !== undefined) this.#settleCard(cardId, created)
    return items
  }

  remove(id: string) {
    if (!id) throw new Error('Choose a Vault item.')
    return this.#change(id, () => undefined)
  }

  revoke(id: string, agentId: string, scope?: 'totp') {
    return this.#change(id, entry => {
      if (!entry || entry.item.kind === 'payment' || entry.item.kind === 'passkey') throw new Error('This item has no saved permissions.')
      if (scope === 'totp' && entry.item.kind === 'login') {
        entry.item.totpAllowedAgents = entry.item.totpAllowedAgents?.filter(agent => agent.id !== agentId)
        return entry
      }
      entry.item.allowedAgents = entry.item.allowedAgents?.filter(agent => agent.id !== agentId)
      return entry
    })
  }

  #change(id: string | undefined, update: (previous?: Entry) => Entry | undefined, file = this.#file()) {
    return this.#serial(async () => {
      const entries = await this.#read(file)
      if (file !== this.#file()) throw new Error('Vault account changed.')
      const index = entries.findIndex(entry => entry.item.id === id)
      if (id !== undefined && index < 0) throw new Error('Vault item not found.')
      const next = update(entries[index])
      if (next) {
        if (next.item.kind === 'env' && entries.some(({ item }) =>
          item.kind === 'env' && item.label === next.item.label && item.id !== id)) {
          throw new Error('That variable already exists. Edit it to replace the value.')
        }
        if (index === -1) entries.push(next)
        else entries[index] = next
      } else {
        entries.splice(index, 1)
      }
      await writePrivate(file, this.storage.encryptString(JSON.stringify(entries)))
      return entries.map(entry => entry.item)
    })
  }

  async #signIn(request: FillRequest, fill: ReturnType<VaultAccess['prepareFill']>, entry: Entry, approveTotp?: () => Promise<void>) {
    const { item, secret, totp } = entry
    if (item.kind !== 'login' || !secret) throw new Error('Login unavailable.')
    const { origin } = item
    let issued = false
    const issueTotp = async () => {
      if (issued) throw new Error('A code has already been used for this sign-in.')
      issued = true
      if (totp) {
        await approveTotp?.()
        return parseVaultTotp(totp).generate()
      }
      // Only a recognized verification form can open this card. The model cannot select a login to edit.
      if (!request.turnId) throw new Error('TOTP setup requires an active chat turn.')
      const saved = await this.#show({
        id: randomUUID(), status: 'pending', kind: 'login', label: item.label, loginOrigin: origin,
        agent: request.agent, threadId: request.threadId, turnId: request.turnId, waitForSave: true, totpOnly: true,
      }, entry)
      if (!saved?.totp) throw new Error('TOTP setup cancelled. Stop this sign-in. Do not retry.')
      return parseVaultTotp(saved.totp).generate()
    }
    await fill({ kind: 'login', username: item.username, password: secret }, issueTotp)
    return {
      filled: true, submitted: true, origin,
      next: `Check the sign-in result with noop-orch vault browser --id ${item.id} --operation snapshot and continue the task. For verification or a failed login, ask the user to take over. Do not resubmit.`,
    }
  }

  async request(request: VaultRequest, access: VaultAccess): Promise<Record<string, unknown>> {
    if (request.action === 'suggest') {
      const { threadId, turnId, kind, waitForSave, api } = request.suggestion
      if (kind === 'env' && waitForSave) {
        if (!api) throw new Error('Include the API request to approve with this key.')
        validateVaultApiCall(api)
      } else if (api) throw new Error('Only a required API key can include a request.')
      const label = text(request.suggestion.label)
      const id = randomUUID()
      const contactFields = waitForSave && kind === 'contact' ? request.suggestion.contactFields : undefined
      if (kind === 'contact' && waitForSave && (!contactFields?.length || contactFields.some(field => !CONTACT_FIELDS.includes(field)))) {
        throw new Error('Specify the required contact fields.')
      }
      const loginOrigin = waitForSave && kind === 'login' ? vaultWebsite(text(request.suggestion.loginOrigin, 2048)).origin : undefined
      // Pin the active tab and URL before asking the user to authorize this sign-in.
      const login: FillRequest | undefined = loginOrigin ? {
        action: 'fill', id, origin: loginOrigin, threadId, turnId, agent: request.agent, caller: request.agent.label,
      } : undefined
      const fill = login && access.prepareFill(login.origin, login)
      const pending = this.#show({
        id, status: 'pending', threadId, turnId, kind, label, waitForSave, agent: request.agent, api, loginOrigin, contactFields,
        name: kind === 'contact' && (!contactFields || contactFields.includes('name')) ? text(request.suggestion.name) : undefined,
        email: kind === 'contact' && (!contactFields || contactFields.includes('email')) ? text(request.suggestion.email, 320) : undefined,
      })
      if (pending) {
        const entry = await pending
        if (!entry) return { cancelled: true, next: 'Vault request cancelled. Stop this operation and do not ask again.' }
        const { item, secret } = entry
        if (login && fill) {
          return { saved: true, id: item.id, kind, ...await this.#signIn(login, fill, entry) }
        }
        if (contactFields && item.kind === 'contact') {
          return {
            saved: true, id: item.id, kind, contact: contactValues(item, contactFields),
            next: 'Continue the task with these approved details. Do not request them again.',
          }
        }
        if (api && item.kind === 'env' && secret) {
          // One use is the exact request shown on the card. No transferable permission or second tool call.
          const response = await requestVaultApi(item, secret, api, 'approved-on-save')
          return {
            saved: true, id: item.id, kind: item.kind, origin: item.origin, ...response,
            next: 'Noop already sent this request. Continue with the result. Do not send it again.',
          }
        }
        return {
          saved: true, id: item.id, kind: item.kind,
          ...('origin' in item && { origin: item.origin }),
          next: 'Continue the original task now using this id with the appropriate Vault action. No access has been granted yet.',
        }
      }
      return { shown: true, next: 'The Save to Vault card is ready. Only the user can save it. Continue the task without asking for private values.' }
    }
    const file = this.#file()
    // Order permission checks after pending revocations, but never hold the queue over a dialog or HTTP call.
    const entries = await this.#serial(() => this.#read(file))
    if (file !== this.#file()) throw new Error('Vault account changed.')
    if (request.action === 'search') {
      const query = text(request.query, 500).toLowerCase()
      if (!query) throw new Error('Specify a name, website, hint or item type.')
      const rows = entries.map(searchable).filter(row =>
        [row.kind, row.label, row.hint, 'origin' in row ? row.origin : '', 'last4' in row ? row.last4 : '',
          'hasTotp' in row && row.hasTotp ? 'totp' : '']
          .some(value => value.toLowerCase().includes(query)))
      return { count: rows.length, rows }
    }
    const entry = entries.find(({ item }) => item.id === request.id)
    if (!entry) throw new Error('Vault item not found.')
    const { item, secret } = entry
    const { agent } = request
    let authorizedEntry = entry
    const checkUnchanged = (current?: Entry) => {
      if (this.#file() !== file || !isDeepStrictEqual(current, authorizedEntry)) {
        throw new Error('Vault item changed. No access was granted.')
      }
    }
    const confirm = async (message: string, detail: string, scope?: ContactField[] | 'totp') => {
      const item = authorizedEntry.item
      const fields = Array.isArray(scope) ? scope : undefined
      const canRemember = item.kind !== 'payment' && item.kind !== 'passkey'
      const saved = canRemember ? item.allowedAgents?.find(grant => grant.id === agent.id) : undefined
      if (scope === 'totp' && item.kind === 'login') {
        checkUnchanged((await this.#serial(() => this.#read(file))).find(candidate => candidate.item.id === item.id))
        if (item.totpAllowedAgents?.some(grant => grant.id === agent.id)) return
      } else if (saved && (item.kind !== 'contact' || fields?.every(field => saved.fields?.includes(field)))) return
      const scopeNote = agent.id.startsWith('bot:')
        ? 'Always allow applies to this bot in all its chats, even if you switch harnesses.'
        : 'Always allow applies only to this chat.'
      const decision = await access.confirm(message,
        [`Requested by ${request.caller}`, canRemember && scopeNote, detail].filter(Boolean).join('\n\n'), canRemember)
      if (decision === 'always' && canRemember) {
        const grant = {
          ...agent,
          ...(item.kind === 'login' && { signIn: true as const }),
          ...(fields && { fields: CONTACT_FIELDS.filter(field => fields.includes(field) || saved?.fields?.includes(field)) }),
        }
        const others = item.allowedAgents?.filter(existing => existing.id !== agent.id) ?? []
        const next = scope === 'totp' && item.kind === 'login'
          ? { ...item, totpAllowedAgents: [...(item.totpAllowedAgents ?? []), agent] }
          : { ...item, allowedAgents: [...others, grant] }
        await this.#change(item.id, current => {
          checkUnchanged(current)
          return { ...entry, item: next }
        }, file)
        authorizedEntry = { ...entry, item: next }
        if (file !== this.#file()) throw new Error('Vault account changed.')
        return
      }
      if (decision !== 'once') throw new Error('The user declined Vault access. Stop and do not try again.')
      checkUnchanged((await this.#read(file)).find(candidate => candidate.item.id === item.id))
    }
    if (request.action === 'contact' && item.kind === 'contact') {
      const fields = CONTACT_FIELDS.filter(field => request.fields.includes(field))
      if (!fields.length || fields.length !== request.fields.length || fields.some(field => !item[field])) {
        throw new Error('Choose only available contact fields.')
      }
      await confirm(`Share ${fields.join(', ')} for “${item.label}” with ${agent.label}?`,
        'These details may appear in chat history. Always allow lets this agent read these fields again without asking. Revoke access in Settings → Vault.',
        fields)
      return { contact: contactValues(item, fields) }
    }
    if (request.action === 'request' && item.kind === 'env' && secret) {
      return requestVaultApi(item, secret, request, { agent, confirm })
    }
    if (item.kind === 'passkey' && request.action === 'passkey' && access.passkey) {
      await confirm(`Allow ${agent.label} to continue after you sign in to ${item.origin}?`,
        'Choose the passkey on the sign-in page and verify in the separate Chrome window. This chat can read and interact with that site after verification. Close the window to end access.')
      await access.passkey(request, item.signInUrl)
      return { verified: true, origin: item.origin, next: `Check the result with noop-orch vault browser --id ${item.id} --operation snapshot and continue the task. Never submit payment.` }
    }
    if (item.kind === 'passkey' && request.action === 'browser' && access.passkeyBrowser) {
      return { result: await access.passkeyBrowser(request) }
    }
    if (request.action === 'browser' && item.kind === 'login' && secret && access.browser) {
      const result = await access.browser(request)
      const output = JSON.stringify(result) ?? ''
      const otp = entry.totp && parseVaultTotp(entry.totp)
      if (output.includes(JSON.stringify(secret).slice(1, -1)) ||
          (otp && (output.toUpperCase().includes(otp.secret.base32) || output.includes(otp.generate()) ||
            output.includes(otp.generate({ timestamp: Date.now() - otp.period * 1000 }))))) {
        throw new Error('Noop withheld a page result containing login details.')
      }
      return { result }
    }
    if (request.action === 'fill' && secret && (item.kind === 'payment' || item.kind === 'login')) {
      const { origin } = vaultWebsite(text(request.origin, 2048))
      if (item.kind === 'login' && origin !== item.origin) throw new Error('This login belongs to a different website.')
      const fill = access.prepareFill(origin, request)
      if (item.kind === 'payment') {
        await confirm(`Fill card ending in ${item.last4} on ${origin}?`,
          `“${item.label}” · The website can read the filled values. Only you should submit payment.`)
        await fill({ kind: 'payment', number: secret, expiry: item.expiry })
        return { filled: true, submitted: false, origin, next: 'Stop here. Only the user can submit payment.' }
      }
      await confirm(`Allow ${agent.label} to sign in to ${origin} using “${item.label}”?`,
        `Noop will submit the login for ${item.username}. The agent can continue working in the signed-in tab. ` +
        'Always allow lets this agent sign in again without asking. Revoke access in Settings → Vault.')
      return this.#signIn(request, fill, authorizedEntry, () =>
        confirm(`Allow ${agent.label} to use a TOTP code on ${origin}?`,
          `Noop will submit a sign-in code for ${item.username}. Always allow covers future sign-ins with this account and setup key. Revoke TOTP access in Settings → Vault.`, 'totp'))
    }
    throw new Error('That action is not available for this item. Vault cannot reveal secret values.')
  }
}
