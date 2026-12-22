import { useState } from 'react'
import { CreditCard, Fingerprint, KeyRound, Terminal, UserRound } from 'lucide-react'
import { cn } from '@/lib/utils'
import type { ContactField, VaultItem, VaultKind } from '../../../shared/vault'

export const categories = {
  login: { title: 'Logins', item: 'login', noun: 'login', menu: 'Login', icon: KeyRound },
  passkey: { title: 'Passkeys', item: 'passkey', noun: 'passkey', menu: 'Passkey', icon: Fingerprint },
  payment: { title: 'Payments', item: 'payment card', noun: 'card', menu: 'Payment card', icon: CreditCard },
  contact: { title: 'Contact info', item: 'contact', noun: 'contact info', menu: 'Contact info', icon: UserRound },
  env: { title: 'Env secrets', item: 'env secret', noun: 'secret', menu: 'Env secret', icon: Terminal },
}

/** The renderer's display order. `VAULT_KINDS` in shared stays as is for main and the native UI. */
export const KIND_ORDER: readonly VaultKind[] = ['login', 'payment', 'contact', 'env', 'passkey']

export const contactFieldLabels: Record<ContactField, string> = {
  name: 'Full name', email: 'Email', phone: 'Phone', address: 'Address',
}

export function siteHost(origin: string) {
  try {
    return new URL(origin).host
  } catch {
    return origin
  }
}

export function itemTitle(item: VaultItem) {
  return item.kind === 'login' && !item.label ? siteHost(item.origin) : item.label
}

export function itemSubtitle(item: VaultItem) {
  switch (item.kind) {
    case 'login': {
      const host = siteHost(item.origin)
      return item.label && item.label !== host ? `${host} · ${item.username}` : item.username
    }
    case 'contact': return item.name || item.email || item.phone || item.address
    case 'payment': return `${item.brand ?? 'Card'} •••• ${item.last4}`
    case 'env': return item.origin ? siteHost(item.origin) : ''
    case 'passkey': return siteHost(item.origin)
  }
}

export function sortItems(items: VaultItem[]) {
  return [...items].sort((a, b) =>
    KIND_ORDER.indexOf(a.kind) - KIND_ORDER.indexOf(b.kind)
    || itemTitle(a).localeCompare(itemTitle(b), undefined, { sensitivity: 'base' }))
}

/** Only the site's own icon, never a third-party favicon service. Falls back to the kind's icon. */
function SiteIcon({ host, fallback: Icon }: { host: string; fallback: typeof KeyRound }) {
  const [step, setStep] = useState(0)
  const sources = [`https://${host}/apple-touch-icon.png`, `https://${host}/favicon.ico`]
  if (step >= sources.length) return <Icon size={15} aria-hidden="true" />
  return (
    <img
      key={step}
      src={sources[step]}
      alt=""
      referrerPolicy="no-referrer"
      loading="lazy"
      className="size-full object-cover"
      onError={() => setStep(value => value + 1)}
      onLoad={event => { if (event.currentTarget.naturalWidth <= 1) setStep(value => value + 1) }}
    />
  )
}

export function ItemTile({ item, className }: { item: VaultItem; className?: string }) {
  const Icon = categories[item.kind].icon
  const host = item.kind === 'login' || item.kind === 'passkey' ? siteHost(item.origin) : ''
  return (
    <span className={cn('grid size-7 shrink-0 place-items-center overflow-hidden rounded-[7px] border bg-card text-ink-icon', className)}>
      {host ? <SiteIcon key={host} host={host} fallback={Icon} /> : <Icon size={15} aria-hidden="true" />}
    </span>
  )
}

/** Link's mark: green rounded square with the dark arrow. */
export function LinkMark({ className }: { className?: string }) {
  return (
    <svg viewBox="0 0 40 40" className={cn('size-7 shrink-0', className)} aria-hidden="true">
      <rect width="40" height="40" rx="9" fill="#00D66F" />
      <path d="M11.5 8.5h8.2L30 20 17.6 32.5h-7.4L20.6 20z" fill="#011E0F" />
    </svg>
  )
}

/** Shared field styling for the Vault dialogs and save cards. */
export const fieldClass = 'h-[38px] rounded-xl px-3.5 text-sm shadow-none focus-visible:border-faint focus-visible:ring-foreground/10'
export const selectClass = 'h-[38px]! w-full rounded-xl px-3.5 text-sm shadow-none focus-visible:border-faint focus-visible:ring-foreground/10'
