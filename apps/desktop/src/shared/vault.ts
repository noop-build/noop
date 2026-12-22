export const VAULT_KINDS = ['login', 'passkey', 'payment', 'contact', 'env'] as const
export type VaultKind = (typeof VAULT_KINDS)[number]
export const CONTACT_FIELDS = ['name', 'email', 'phone', 'address'] as const
export type ContactField = (typeof CONTACT_FIELDS)[number]
export type VaultApiAuth = 'bearer' | 'x-api-key'
export type VaultApiCall = { method: string; path: string; body?: string }
export type VaultApproval = 'deny' | 'once' | 'always'
type SaveApproval = Exclude<VaultApproval, 'deny'>
/** Derived by the daemon from the verified main agent, never from CLI flags. */
export type VaultAgent = { id: string; label: string }
export type VaultGrant = VaultAgent & { fields?: ContactField[]; signIn?: true }
export type VaultAddress = { line1: string; line2: string; city: string; region: string; postalCode: string; country: string }
/** Structured contact details. `address`, `email` and `phone` stay the agent-facing strings. */
type VaultContactExtras = { addressParts?: VaultAddress; otherEmails?: string[]; otherPhones?: string[] }

/** A card can suggest a public label and contact details the user already typed in chat. */
export type VaultSuggestion = {
  threadId: string
  turnId: string
  kind: VaultKind
  label: string
  /** The requesting turn is blocked until this card is saved or dismissed. */
  waitForSave?: boolean
  /** Only for a missing API key. The user supplies the origin and authentication locally. */
  api?: VaultApiCall
  loginOrigin?: string
  contactFields?: ContactField[]
  name?: string
  email?: string
}
export type VaultCard = VaultSuggestion & {
  id: string
  status: 'pending' | 'saved'
  agent: VaultAgent
  /** Only Desktop can request setup during an active sign-in. */
  totpOnly?: boolean
}

/** The Settings view excludes passwords, TOTP keys and codes, card numbers and env values. */
export type VaultItem = { id: string; label: string; hint: string } & (
  | { kind: 'login'; origin: string; username: string; allowedAgents?: VaultGrant[]; hasTotp?: boolean; totpAllowedAgents?: VaultAgent[] }
  | { kind: 'passkey'; origin: string; signInUrl: string }
  | { kind: 'payment'; last4: string; expiry: string; brand?: string }
  | ({ kind: 'contact'; allowedAgents?: VaultGrant[] } & Record<ContactField, string> & VaultContactExtras)
  | { kind: 'env'; origin?: string; auth?: VaultApiAuth; allowedAgents?: VaultGrant[] }
)

export type VaultDraft = {
  id?: string
  kind: VaultKind
  label: string
  hint: string
  origin?: string
  auth?: VaultApiAuth
  /** Local decisions for the operation displayed on this card only. */
  apiApproval?: SaveApproval
  loginApproval?: SaveApproval
  totpApproval?: SaveApproval
  contactApproval?: SaveApproval
  username?: string
  signInUrl?: string
  totp?: string
  removeTotp?: boolean
  expiry?: string
  /** Empty when keeping an existing password, card number or env value. */
  secret?: string
} & Partial<Record<ContactField, string>> &
  VaultContactExtras

/** The only operations an agent can request over the daemon connection. */
export type VaultRequest =
  | { action: 'search'; query: string }
  | { action: 'suggest'; agent: VaultAgent; suggestion: VaultSuggestion }
  | ({ caller: string; agent: VaultAgent; id: string } & (
      | { action: 'contact'; fields: string[] }
      | { action: 'fill'; origin: string; threadId: string; turnId?: string }
      | { action: 'passkey'; threadId: string }
      | { action: 'browser'; threadId: string; input: { operation: string; selector?: string; value?: string } }
      | ({ action: 'request' } & VaultApiCall)
    ))

export type VaultHandler = (request: VaultRequest) => Promise<Record<string, unknown>>

export function vaultWebsite(value: string) {
  let url: URL
  try {
    url = new URL(value.includes('://') ? value : 'https://' + value)
  } catch {
    throw new Error('Enter a valid website.')
  }
  if (url.protocol !== 'https:' || url.username || url.password || !url.hostname) {
    throw new Error('Use an HTTPS website without embedded credentials.')
  }
  return url
}

/** Use the same normalized origin in the approval preview and the authenticated request. */
export function vaultApiOrigin(site: string) {
  const url = vaultWebsite(site.trim())
  if (url.href !== url.origin + '/') throw new Error('Enter just the API origin, without a path, query or fragment.')
  return url.origin
}
