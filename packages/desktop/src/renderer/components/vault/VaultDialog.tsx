import { useState, type ReactElement, type ReactNode } from 'react'
import { Dialog } from 'radix-ui'
import { ArrowUpRight, Check, Copy, X } from 'lucide-react'
import { ipcErrorMessage } from '@noop-build/unified-chat-ui'
import { Button } from '@/components/ui/button'
import { cn } from '@/lib/utils'
import type { VaultCard, VaultDraft, VaultItem, VaultKind } from '../../../shared/vault'
import { ItemTile, contactFieldLabels, itemTitle, siteHost } from './model'
import { VaultForm } from './VaultForm'

/** Centered dialog shell. Esc and the backdrop do nothing while `busy`. */
export function DialogShell({ open, onOpenChange, busy, wide, trigger, description, returnFocus, children }: {
  open: boolean
  onOpenChange(open: boolean): void
  busy?: boolean
  wide?: boolean
  trigger?: ReactElement
  description?: boolean
  /** Without a trigger, where focus goes back on close. */
  returnFocus?(): HTMLElement | null | undefined
  children: ReactNode
}) {
  return (
    <Dialog.Root open={open} onOpenChange={value => { if (!busy) onOpenChange(value) }}>
      {trigger && <Dialog.Trigger asChild>{trigger}</Dialog.Trigger>}
      <Dialog.Portal>
        <Dialog.Overlay className="fixed inset-0 z-50 bg-black/40 duration-150 data-[state=open]:animate-in data-[state=open]:fade-in-0 motion-reduce:animate-none" />
        <Dialog.Content
          {...(description ? {} : { 'aria-describedby': undefined })}
          onCloseAutoFocus={returnFocus ? event => { event.preventDefault(); returnFocus()?.focus() } : undefined}
          className={cn(
            'fixed top-1/2 left-1/2 z-50 flex max-h-[calc(100vh-48px)] w-[min(480px,calc(100vw-32px))] -translate-x-1/2 -translate-y-1/2 flex-col overflow-hidden rounded-3xl bg-card text-card-foreground shadow-[0_24px_64px_-12px_rgb(0_0_0/0.28)] outline-none',
            'duration-200 ease-out data-[state=open]:animate-in data-[state=open]:fade-in-0 data-[state=open]:zoom-in-[0.97] motion-reduce:animate-none',
            wide && 'w-[min(640px,calc(100vw-32px))]',
          )}
        >
          {children}
        </Dialog.Content>
      </Dialog.Portal>
    </Dialog.Root>
  )
}

function CloseButton() {
  return (
    <Dialog.Close asChild>
      <Button type="button" variant="ghost" size="icon-pill" aria-label="Close"><X /></Button>
    </Dialog.Close>
  )
}

function Row({ label, children, action }: { label: string; children: ReactNode; action?: ReactNode }) {
  return (
    <div className="grid min-h-12 grid-cols-[110px_minmax(0,1fr)_auto] items-center gap-3 border-t px-4 py-3 first:border-t-0">
      <span className="text-xs text-muted-foreground">{label}</span>
      <span className="min-w-0 text-sm break-words">{children}</span>
      {action ?? <span />}
    </div>
  )
}

const Dots = () => <span aria-label="Hidden" className="tracking-[0.2em]">••••••••••••</span>

function DetailRows({ item }: { item: VaultItem }) {
  const [copied, setCopied] = useState(false)
  const [copyError, setCopyError] = useState('')
  const hint = item.hint && <Row label="Hints">{item.hint}</Row>
  switch (item.kind) {
    case 'login': {
      const host = siteHost(item.origin)
      return (
        <>
          <Row label="Website" action={
            <Button asChild variant="ghost" size="icon-sm" className="rounded-full">
              <a href={item.origin} target="_blank" rel="noreferrer" aria-label={`Open ${host}`}><ArrowUpRight className="size-4" /></a>
            </Button>
          }>{host}</Row>
          <Row label="Username">{item.username}</Row>
          <Row label="Password"><Dots /></Row>
          {item.hasTotp && <Row label="TOTP setup key">Saved</Row>}
          {hint}
        </>
      )
    }
    case 'passkey':
      return (
        <>
          <Row label="Website">{siteHost(item.origin)}</Row>
          <Row label="Sign-in page"><span className="break-all">{item.signInUrl}</span></Row>
          {hint}
        </>
      )
    case 'payment':
      return (
        <>
          <Row label="Card">{item.brand ?? 'Card'} •••• {item.last4}</Row>
          <Row label="Expires">{item.expiry}</Row>
          {hint}
        </>
      )
    case 'contact': {
      const emails = [item.email, ...(item.otherEmails ?? [])].filter(Boolean)
      const phones = [item.phone, ...(item.otherPhones ?? [])].filter(Boolean)
      return (
        <>
          {item.name && <Row label="Full name">{item.name}</Row>}
          {!!emails.length && <Row label={emails.length > 1 ? 'Emails' : 'Email'}>{emails.map(v => <span key={v} className="block">{v}</span>)}</Row>}
          {!!phones.length && <Row label={phones.length > 1 ? 'Phones' : 'Phone'}>{phones.map(v => <span key={v} className="block">{v}</span>)}</Row>}
          {item.address && <Row label="Address"><span className="whitespace-pre-line">{item.address}</span></Row>}
          {hint}
        </>
      )
    }
    case 'env':
      return (
        <>
          <Row label="Variable"><span className="font-mono text-[13px] break-all">{item.label}</span></Row>
          <Row label="Value" action={
            <Button type="button" variant="ghost" size="icon-sm" className="rounded-full" aria-label={copied ? 'Copied' : 'Copy value'}
              onClick={async () => {
                setCopyError('')
                try {
                  setCopied(await window.noopDesktop.vault.copyEnv(item.id))
                } catch (cause) {
                  setCopyError(ipcErrorMessage(cause, 'Could not copy the secret.'))
                }
              }}>
              {copied ? <Check className="size-4" /> : <Copy className="size-4" />}
            </Button>
          }>
            <Dots />
            {copyError && <span role="alert" className="mt-1 block text-xs text-destructive">{copyError}</span>}
          </Row>
          {item.origin && <Row label="API origin">{siteHost(item.origin)}</Row>}
          {item.origin && <Row label="Authentication">{item.auth === 'x-api-key' ? 'X-API-Key' : 'Authorization · Bearer'}</Row>}
          {hint}
        </>
      )
  }
}

function grants(item: VaultItem) {
  const rows: { id: string; label: string; scope: string; totp?: boolean }[] = []
  if (item.kind === 'login') {
    for (const agent of item.allowedAgents ?? []) rows.push({ id: agent.id, label: agent.label, scope: 'Password' })
    for (const agent of item.totpAllowedAgents ?? []) rows.push({ id: agent.id, label: agent.label, scope: 'TOTP codes', totp: true })
  } else if (item.kind === 'contact') {
    for (const agent of item.allowedAgents ?? []) {
      rows.push({ id: agent.id, label: agent.label, scope: agent.fields?.map(field => contactFieldLabels[field]).join(', ') || 'Contact info' })
    }
  } else if (item.kind === 'env') {
    for (const agent of item.allowedAgents ?? []) rows.push({ id: agent.id, label: agent.label, scope: 'API requests' })
  }
  return rows
}

export function ItemDetail({ item, busy, error, onEdit, onRemove, onRevoke }: {
  item: VaultItem
  busy: boolean
  error: string
  onEdit(): void
  onRemove(): void
  onRevoke(agentId: string, scope?: 'totp'): void
}) {
  const allowed = grants(item)
  return (
    <>
      <header className="flex items-center gap-3 px-6 pt-6 pb-4">
        <ItemTile item={item} />
        <Dialog.Title className="min-w-0 flex-1 truncate text-[17px] font-medium">{itemTitle(item)}</Dialog.Title>
        <CloseButton />
      </header>
      <div className="min-h-0 overflow-y-auto px-6">
        <div className="rounded-xl border"><DetailRows item={item} /></div>
        {!!allowed.length && (
          <section className="mt-5" aria-labelledby="vault-allowed">
            <h3 id="vault-allowed" className="px-1 pb-2 text-xs text-muted-foreground">Allowed without asking</h3>
            <div className="rounded-xl border">
              {allowed.map(grant => (
                <div key={grant.id + grant.scope} className="flex min-h-12 items-center gap-3 border-t px-4 py-2.5 first:border-t-0">
                  <span className="grid min-w-0 flex-1">
                    <span className="text-sm break-words">{grant.label}</span>
                    <span className="text-xs text-muted-foreground">{grant.scope}</span>
                  </span>
                  <Button type="button" variant="soft" size="pill-sm" disabled={busy}
                    aria-label={`Revoke ${grant.scope} access for ${grant.label}`}
                    onClick={() => onRevoke(grant.id, grant.totp ? 'totp' : undefined)}>Revoke</Button>
                </div>
              ))}
            </div>
          </section>
        )}
      </div>
      {error && <p className="px-6 pt-3 text-[13px] text-destructive" role="alert">{error}</p>}
      <footer className="flex items-center gap-2 px-6 pt-5 pb-6">
        <Button type="button" variant="ghost" size="pill" className="-ml-3 text-destructive hover:bg-danger-soft hover:text-destructive" disabled={busy} onClick={onRemove}>Remove</Button>
        <Button type="button" variant="soft" size="pill" className="ml-auto" disabled={busy} onClick={onEdit}>Edit</Button>
        <Dialog.Close asChild>
          <Button type="button" variant="strong" size="pill" disabled={busy}>Done</Button>
        </Dialog.Close>
      </footer>
    </>
  )
}

export function RemoveConfirm({ item, busy, error, onCancel, onConfirm }: {
  item: VaultItem; busy: boolean; error: string; onCancel(): void; onConfirm(): void
}) {
  return (
    <>
      <header className="px-6 pt-6 pb-2">
        <Dialog.Title className="text-[17px] font-medium break-words">Remove “{itemTitle(item)}”?</Dialog.Title>
      </header>
      <p className="px-6 text-sm text-muted-foreground">It is deleted from this device and agents lose access to it. This can’t be undone.</p>
      {error && <p className="px-6 pt-3 text-[13px] text-destructive" role="alert">{error}</p>}
      <footer className="flex items-center justify-end gap-2 px-6 pt-6 pb-6">
        <Button type="button" variant="soft" size="pill" disabled={busy} onClick={onCancel}>Cancel</Button>
        <Button type="button" variant="destructive" size="pill" disabled={busy} onClick={onConfirm}>{busy ? 'Removing…' : 'Remove'}</Button>
      </footer>
    </>
  )
}

export type ItemView =
  | { mode: 'detail'; id: string }
  | { mode: 'remove'; id: string }
  | { mode: 'form'; kind: VaultKind; id?: string }

/** Detail, edit and remove views of one item, inside an open dialog. */
export function ItemViews({ view, items, setView, setItems, close, onSaved, busy, setBusy }: {
  view: ItemView
  items: VaultItem[]
  setView(view: ItemView): void
  setItems(items: VaultItem[]): void
  close(): void
  onSaved(kind: VaultKind): void
  busy: boolean
  setBusy(busy: boolean): void
}) {
  const [error, setError] = useState('')
  const item = 'id' in view && view.id ? items.find(row => row.id === view.id) : undefined
  const run = async (action: () => Promise<VaultItem[]>, fallback: string, after: (items: VaultItem[]) => void) => {
    setBusy(true)
    setError('')
    try {
      const next = await action()
      setItems(next)
      after(next)
    } catch (cause) {
      setError(ipcErrorMessage(cause, fallback))
    } finally {
      setBusy(false)
    }
  }
  const go = (next: ItemView) => { setError(''); setView(next) }
  const api = window.noopDesktop.vault

  if (view.mode === 'form') {
    return (
      <VaultForm key={view.id ?? view.kind} kind={view.kind} item={item} busy={busy} error={error}
        onSubmit={draft => void run(() => api.save(draft), 'Could not save the item.', () => { close(); onSaved(draft.kind) })}
        onCancel={() => item ? go({ mode: 'detail', id: item.id }) : close()}
        onRemove={item ? () => go({ mode: 'remove', id: item.id }) : undefined} />
    )
  }
  if (!item) return null
  if (view.mode === 'remove') {
    return (
      <RemoveConfirm item={item} busy={busy} error={error}
        onCancel={() => go({ mode: 'detail', id: item.id })}
        onConfirm={() => void run(() => api.remove(item.id), 'Could not remove the item.', close)} />
    )
  }
  return (
    <ItemDetail item={item} busy={busy} error={error}
      onEdit={() => go({ mode: 'form', kind: item.kind, id: item.id })}
      onRemove={() => go({ mode: 'remove', id: item.id })}
      onRevoke={(agentId, scope) => void run(() => api.revoke(item.id, agentId, scope), 'Could not revoke access.', () => {})} />
  )
}

/** Opens straight on the add form for a save card, prefilled from the card. */
export function VaultDialog({ card, children }: { card: VaultCard; children: ReactElement }) {
  const [open, setOpen] = useState(false)
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')
  const save = async (draft: VaultDraft) => {
    setBusy(true)
    setError('')
    try {
      await window.noopDesktop.vault.save(draft, card.id)
      setOpen(false)
    } catch (cause) {
      setError(ipcErrorMessage(cause, 'Could not save the item.'))
    } finally {
      setBusy(false)
    }
  }
  return (
    <DialogShell open={open} onOpenChange={value => { setOpen(value); setError('') }} busy={busy} trigger={children}>
      <VaultForm kind={card.kind} card={card} busy={busy} error={error} onSubmit={draft => void save(draft)} onCancel={() => setOpen(false)} />
    </DialogShell>
  )
}
