export const VAULT_KINDS = ['login', 'payment', 'contact', 'env'] as const
export type VaultKind = (typeof VAULT_KINDS)[number]
export const CONTACT_FIELDS = ['name', 'email', 'phone', 'address'] as const
export type ContactField = (typeof CONTACT_FIELDS)[number]

/** The Settings view. Passwords, card numbers and env values are write-only. */
export type VaultItem = { id: string; label: string; hint: string } & (
  | { kind: 'login'; origin: string; username: string }
  | { kind: 'payment'; last4: string; expiry: string }
  | ({ kind: 'contact' } & Record<ContactField, string>)
  | { kind: 'env' }
)

export type VaultDraft = {
  id?: string
  kind: VaultKind
  label: string
  hint: string
  origin?: string
  username?: string
  expiry?: string
  /** Empty when keeping an existing password, card number or env value. */
  secret?: string
} & Partial<Record<ContactField, string>>

/** The only operations an agent can request over the daemon connection. */
export type VaultRequest =
  | { action: 'search'; query: string }
  | { action: 'contact'; caller: string; id: string; fields: string[] }
  | { action: 'fill'; caller: string; id: string; origin: string }

export type VaultHandler = (request: VaultRequest) => Promise<Record<string, unknown>>
