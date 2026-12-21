export const VAULT_KINDS = ['login', 'passkey', 'payment', 'contact', 'env'] as const
export type VaultKind = (typeof VAULT_KINDS)[number]
export const CONTACT_FIELDS = ['name', 'email', 'phone', 'address'] as const
export type ContactField = (typeof CONTACT_FIELDS)[number]
export type VaultApiAuth = 'bearer' | 'x-api-key'
export type VaultApproval = 'deny' | 'once' | 'always'
/** Derived by the daemon from the verified main agent, never from CLI flags. */
export type VaultAgent = { id: string; label: string }
export type VaultGrant = VaultAgent & { fields?: ContactField[]; signIn?: true }

/** A card can suggest a public label and contact details the user already typed in chat. */
export type VaultSuggestion = {
  threadId: string
  turnId: string
  kind: VaultKind
  label: string
  /** The requesting turn is blocked until this card is saved or dismissed. */
  waitForSave?: boolean
  name?: string
  email?: string
}
export type VaultCard = VaultSuggestion & { id: string; status: 'pending' | 'saved' }

/** The Settings view excludes passwords, TOTP keys and codes, card numbers and env values. */
export type VaultItem = { id: string; label: string; hint: string } & (
  | { kind: 'login'; origin: string; username: string; allowedAgents?: VaultGrant[]; hasTotp?: boolean; totpAllowedAgents?: VaultAgent[] }
  | { kind: 'passkey'; origin: string; signInUrl: string }
  | { kind: 'payment'; last4: string; expiry: string }
  | ({ kind: 'contact'; allowedAgents?: VaultGrant[] } & Record<ContactField, string>)
  | { kind: 'env'; origin?: string; auth?: VaultApiAuth; allowedAgents?: VaultGrant[] }
)

export type VaultDraft = {
  id?: string
  kind: VaultKind
  label: string
  hint: string
  origin?: string
  auth?: VaultApiAuth
  username?: string
  signInUrl?: string
  totp?: string
  removeTotp?: boolean
  expiry?: string
  /** Empty when keeping an existing password, card number or env value. */
  secret?: string
} & Partial<Record<ContactField, string>>

/** The only operations an agent can request over the daemon connection. */
export type VaultRequest =
  | { action: 'search'; query: string }
  | { action: 'suggest'; agent: VaultAgent; suggestion: VaultSuggestion }
  | ({ caller: string; agent: VaultAgent; id: string } & (
      | { action: 'contact'; fields: string[] }
      | { action: 'fill'; origin: string; threadId: string }
      | { action: 'passkey'; threadId: string }
      | { action: 'browser'; threadId: string; input: { operation: string; selector?: string; value?: string } }
      | { action: 'request'; method: string; path: string; body?: string }
    ))

export type VaultHandler = (request: VaultRequest) => Promise<Record<string, unknown>>
