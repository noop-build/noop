import { useEffect, useId, useState, type ReactElement } from 'react'
import { Dialog } from 'radix-ui'
import {
  ChevronDown, ChevronLeft, ChevronRight, Copy, CreditCard, Fingerprint, KeyRound, LockKeyhole,
  Search, Terminal, Trash2, UserRound, Vault, X,
} from 'lucide-react'
import { ipcErrorMessage } from '@noop-build/unified-chat-ui'
import { Button } from '@/components/ui/button'
import { Card } from '@/components/ui/card'
import { DropdownMenu, DropdownMenuContent, DropdownMenuItem, DropdownMenuTrigger } from '@/components/ui/dropdown-menu'
import { Input } from '@/components/ui/input'
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '@/components/ui/select'
import { Textarea } from '@/components/ui/textarea'
import { VAULT_KINDS, type VaultCard, type VaultDraft, type VaultItem, type VaultKind } from '../../shared/vault'

export const categories = {
  login: { title: 'Logins', item: 'login', icon: KeyRound },
  passkey: { title: 'Passkeys', item: 'passkey', icon: Fingerprint },
  payment: { title: 'Payments', item: 'payment card', icon: CreditCard },
  contact: { title: 'Contact info', item: 'contact', icon: UserRound },
  env: { title: 'Env secrets', item: 'env secret', icon: Terminal },
}

export function VaultApiFields({ item, onOriginChange }: {
  item?: Extract<VaultItem, { kind: 'env' }>
  onOriginChange?(value: string): void
}) {
  const authId = useId()
  return (
    <div className="@container">
      <div className="grid gap-3 @min-[380px]:grid-cols-[minmax(0,1fr)_auto]">
        <label className="grid gap-1.5">Allowed API origin{!onOriginChange && ' (optional)'}
          <Input name="origin" required={!!onOriginChange} placeholder="https://api.example.com" spellCheck={false}
            defaultValue={item?.origin ?? ''} onChange={event => onOriginChange?.(event.target.value)} />
        </label>
        <div className="grid gap-1.5">
          <label htmlFor={authId}>Authentication</label>
          <Select name="auth" defaultValue={item?.auth ?? 'bearer'}>
            <SelectTrigger id={authId} className="w-full @min-[380px]:w-48"><SelectValue /></SelectTrigger>
            <SelectContent>
              <SelectItem value="bearer">Authorization · Bearer</SelectItem>
              <SelectItem value="x-api-key">X-API-Key</SelectItem>
            </SelectContent>
          </Select>
        </div>
      </div>
    </div>
  )
}

function subtitle(item: VaultItem) {
  switch (item.kind) {
    case 'contact': return item.name || item.email || item.phone || item.address
    case 'payment': return `•••• ${item.last4} · Expires ${item.expiry}`
    case 'login': return `${new URL(item.origin).host} · ${item.username}${item.hasTotp ? ' · TOTP' : ''}`
    case 'passkey': return `${new URL(item.origin).host} · System passkey`
    case 'env': return item.origin ? `${new URL(item.origin).host} · ••••••••` : '••••••••'
  }
}

export function VaultSection() {
  return (
    <Card as="section" className="grid grid-cols-[20px_minmax(0,1fr)_auto] items-start gap-2.5 bg-inset p-5">
      <Vault className="mt-0.5 text-primary" size={17} aria-hidden="true" />
      <div>
        <h2 className="text-[13px] font-semibold text-foreground">Vault</h2>
        <p className="mt-1 text-[11px] leading-relaxed text-muted-foreground">
          Manage logins, passkeys, cards, contact info and env secrets for your local agents.
        </p>
      </div>
      <VaultDialog><Button variant="outline" size="sm">Open Vault</Button></VaultDialog>
    </Card>
  )
}

export function VaultDialog({ card, children }: { card?: VaultCard; children: ReactElement }) {
  const [open, setOpen] = useState(false)
  const [busy, setBusy] = useState(false)
  return (
    <Dialog.Root open={open} onOpenChange={value => { if (!busy) setOpen(value) }}>
      <Dialog.Trigger asChild>{children}</Dialog.Trigger>
      <Dialog.Portal>
        <Dialog.Overlay className="fixed inset-0 z-50 bg-black/50" />
        <Dialog.Content className="fixed top-1/2 left-1/2 z-50 flex max-h-[calc(100vh-48px)] w-[min(720px,calc(100vw-32px))] -translate-x-1/2 -translate-y-1/2 flex-col overflow-hidden rounded-xl border bg-card text-card-foreground shadow-2xl outline-none">
          <VaultPanel busy={busy} setBusy={setBusy} card={card} close={() => setOpen(false)} />
        </Dialog.Content>
      </Dialog.Portal>
    </Dialog.Root>
  )
}

function VaultPanel({ busy, setBusy, card, close }: {
  busy: boolean; setBusy(value: boolean): void; card?: VaultCard; close(): void
}) {
  const [items, setItems] = useState<VaultItem[] | null>(null)
  const [filter, setFilter] = useState<VaultKind | 'all'>('all')
  const [query, setQuery] = useState('')
  const [editor, setEditor] = useState<{ kind: VaultKind; item?: VaultItem } | null>(card ? { kind: card.kind } : null)
  const [error, setError] = useState('')
  const [removing, setRemoving] = useState(false)
  const [copied, setCopied] = useState(false)
  useEffect(() => {
    if (card) return
    window.noopDesktop.vault.list().then(setItems, cause => setError(ipcErrorMessage(cause, 'Could not open Vault.')))
  }, [card])

  const back = () => {
    if (card) return close()
    setError('')
    setCopied(false)
    setEditor(null)
    setRemoving(false)
  }
  const copyEnv = async (id: string) => {
    setBusy(true)
    setError('')
    try {
      setCopied(await window.noopDesktop.vault.copyEnv(id))
    } catch (cause) {
      setError(ipcErrorMessage(cause, 'Could not copy the secret.'))
    } finally {
      setBusy(false)
    }
  }
  const revoke = async (id: string, agentId: string, scope?: 'totp') => {
    setBusy(true)
    setError('')
    try {
      const updated = await window.noopDesktop.vault.revoke(id, agentId, scope)
      setItems(updated)
      const current = updated.find(row => row.id === id)
      setEditor(current ? { kind: current.kind, item: current } : null)
    } catch (cause) {
      setError(ipcErrorMessage(cause, 'Could not revoke access.'))
    } finally {
      setBusy(false)
    }
  }
  const change = async (draft: VaultDraft | string) => {
    setBusy(true)
    setError('')
    try {
      const api = window.noopDesktop.vault
      setItems(await (typeof draft === 'string' ? api.remove(draft) : api.save(draft, card?.id)))
      if (typeof draft !== 'string') {
        setQuery('')
        if (filter !== 'all') setFilter(draft.kind)
      }
      back()
    } catch (cause) {
      setError(ipcErrorMessage(cause, 'Could not update Vault.'))
    } finally {
      setBusy(false)
    }
  }

  const needle = query.trim().toLowerCase()
  const matches = (items ?? []).filter(item => {
    const details = item.kind === 'contact' ? [item.name, item.email, item.phone, item.address] : [subtitle(item)]
    return [item.label, item.hint, ...details].some(value => value.toLowerCase().includes(needle))
  })
  const visible = matches.filter(item => filter === 'all' || item.kind === filter)
  const item = editor?.item
  const kind = editor?.kind

  return (
    <>
      <header className="flex items-center gap-2 px-5 pt-5 pb-3">
        {editor && !card ? (
          <Button variant="ghost" size="icon-sm" aria-label="Back to Vault" onClick={back} disabled={busy}><ChevronLeft /></Button>
        ) : <Vault size={19} aria-hidden="true" />}
        <Dialog.Title className="flex-1 text-base font-semibold">
          {kind ? `${item ? 'Edit' : 'Add'} ${categories[kind].item}` : 'Vault'}
        </Dialog.Title>
        <Dialog.Close asChild>
          <Button variant="ghost" size="icon-sm" aria-label="Close Vault" disabled={busy}><X /></Button>
        </Dialog.Close>
      </header>
      <Dialog.Description className="px-5 pb-4 text-xs leading-relaxed text-muted-foreground">
        {kind === 'env' ? 'Choose a trusted API origin. When an agent makes a request, you can allow it once or always allow that agent to use this key on this origin.'
          : kind === 'payment' ? 'Noop asks every time before filling a card in Noop Browser. You submit the payment. Noop does not store the security code.'
          : kind === 'login' ? 'Allow an agent to sign in once or always on this site. Passwords and TOTP codes have separate permissions.'
          : kind === 'passkey' ? 'Save the sign-in page for an existing system passkey. Verify in a separate Chrome window and the agent will continue there. Close the window to end access.'
          : kind === 'contact' ? 'Allow an agent to read specific fields once or always. Other fields still need your approval.'
          : 'Agents can search names, hints, sites and card endings. Always allow follows a bot across chats and harnesses. In a chat without a bot, permission stays in that chat.'}
      </Dialog.Description>
      {error && <p className="mx-5 mb-3 text-xs text-destructive" role="alert">{error}</p>}
      {kind ? (
        <form
          className="min-h-0 overflow-y-auto px-5 pb-5"
          autoComplete="off"
          onSubmit={event => {
            event.preventDefault()
            if (busy || removing) return
            const data = Object.fromEntries(new FormData(event.currentTarget))
            void change({ id: item?.id, kind, ...data, removeTotp: data.removeTotp === 'on' } as VaultDraft)
          }}
        >
          <fieldset className="grid gap-3 text-xs font-medium" disabled={busy || removing}>
            <label className="grid gap-1.5">
              {kind === 'env' ? 'Variable name' : 'Item name'}
              <Input name="label" required maxLength={200} defaultValue={item?.label ?? card?.label}
                placeholder={{ login: 'Work account', passkey: 'Work passkey', contact: 'Home', payment: 'Travel card', env: 'SERVICE_API_KEY' }[kind]} />
            </label>
            {kind === 'login' && (
              <>
                <label className="grid gap-1.5">Website
                  <Input name="origin" required placeholder="https://example.com" defaultValue={item?.kind === 'login' ? item.origin : ''} />
                </label>
                <label className="grid gap-1.5">Username or email
                  <Input name="username" required defaultValue={item?.kind === 'login' ? item.username : ''} />
                </label>
              </>
            )}
            {kind === 'passkey' ? (
              <label className="grid gap-1.5">HTTPS sign-in URL
                <Input name="signInUrl" required maxLength={2048} spellCheck={false} placeholder="https://example.com/login"
                  defaultValue={item?.kind === 'passkey' ? item.signInUrl : ''} />
                <span className="text-[11px] font-normal text-muted-foreground">
                  Use a direct link without a query or fragment. Requires Google Chrome and a compatible passkey provider. Your private key stays with the provider.
                </span>
              </label>
            ) : kind === 'contact' ? (
              <>
                <label className="grid gap-1.5">Full name<Input name="name" defaultValue={item?.kind === 'contact' ? item.name : card?.name} /></label>
                <div className="grid grid-cols-2 gap-3">
                  <label className="grid gap-1.5">Email<Input name="email" type="email" defaultValue={item?.kind === 'contact' ? item.email : card?.email} /></label>
                  <label className="grid gap-1.5">Phone<Input name="phone" type="tel" defaultValue={item?.kind === 'contact' ? item.phone : ''} /></label>
                </div>
                <label className="grid gap-1.5">Address<Textarea name="address" rows={2} defaultValue={item?.kind === 'contact' ? item.address : ''} /></label>
              </>
            ) : (
              <label className="grid gap-1.5">
                {kind === 'payment' ? 'Card number' : kind === 'env' ? 'Secret value' : 'Password'}
                <Input name="secret" type="password" required={!item} autoComplete="new-password"
                  inputMode={kind === 'payment' ? 'numeric' : undefined}
                  placeholder={item?.kind === 'payment' ? `•••• ${item.last4} · Leave blank to keep` : item ? 'Leave blank to keep the saved value' : ''} />
              </label>
            )}
            {kind === 'login' && (
              <div className="grid gap-1.5">
                <label className="grid gap-1.5">TOTP setup key {item?.kind === 'login' && item.hasTotp ? '· Saved' : '(optional)'}
                  <Input name="totp" type="password" autoComplete="off" spellCheck={false} maxLength={4096}
                    placeholder={item?.kind === 'login' && item.hasTotp ? 'Leave blank to keep the saved key' : 'Base32 setup key or otpauth://totp/ link'} />
                </label>
                <p className="text-[11px] font-normal text-muted-foreground">
                  Noop generates and submits codes locally when the site asks for one. Agents cannot read the setup key or code.
                </p>
                {item?.kind === 'login' && item.hasTotp && (
                  <label className="flex items-center gap-2 font-normal"><input type="checkbox" name="removeTotp" />Remove TOTP and its permissions on save</label>
                )}
              </div>
            )}
            {kind === 'payment' && (
              <label className="grid gap-1.5">Expiration date
                <Input name="expiry" required placeholder="MM/YY" maxLength={5} defaultValue={item?.kind === 'payment' ? item.expiry : ''} />
              </label>
            )}
            {item?.kind === 'env' && (
              <Button type="button" variant="outline" className="w-fit" size="sm" onClick={() => void copyEnv(item.id)}>
                <Copy />{copied ? 'Copied' : 'Copy saved value'}
              </Button>
            )}
            {kind === 'env' && (
              <div className="grid gap-1.5">
                <VaultApiFields item={item?.kind === 'env' ? item : undefined} />
                <p className="text-[11px] font-normal text-muted-foreground">
                  Leave the origin blank to disable API calls. Use an HTTPS domain without a path.
                </p>
              </div>
            )}
            {item && item.kind !== 'payment' && item.kind !== 'passkey' && !!item.allowedAgents?.length && (
              <div className="grid gap-1.5 rounded-lg border border-border-subtle bg-inset px-3 py-2.5">
                <h3 className="break-all font-semibold">
                  {item.kind === 'contact' ? 'Always allowed for this contact'
                    : item.kind === 'login' ? `Always allowed to use the password on ${item.origin}` : `Always allowed on ${item.origin}`}
                </h3>
                {item.allowedAgents.map(agent => (
                  <div key={agent.id} className="flex items-center justify-between gap-3">
                    <div className="grid min-w-0 gap-0.5 break-words font-normal">
                      <span>{agent.label}</span>
                      {agent.fields && <span className="text-muted-foreground">{agent.fields.join(', ')}</span>}
                    </div>
                    <Button type="button" size="sm" variant="outline" aria-label={`Revoke access for ${agent.label}`}
                      onClick={() => void revoke(item.id, agent.id)}>Revoke</Button>
                  </div>
                ))}
                <p className="text-[11px] font-normal text-muted-foreground">
                  Revoking takes effect immediately. {item.kind === 'contact'
                    ? 'Editing a field clears access to that field.'
                    : item.kind === 'login'
                      ? 'Changing the website, username or password clears these permissions.'
                      : 'Changing the key, origin or authentication clears these permissions.'}
                </p>
              </div>
            )}
            {item?.kind === 'login' && !!item.totpAllowedAgents?.length && (
              <div className="grid gap-1.5 rounded-lg border border-border-subtle bg-inset px-3 py-2.5">
                <h3 className="break-all font-semibold">Always allowed to use TOTP on {item.origin}</h3>
                {item.totpAllowedAgents.map(agent => (
                  <div key={agent.id} className="flex items-center justify-between gap-3">
                    <span className="min-w-0 break-words font-normal">{agent.label}</span>
                    <Button type="button" size="sm" variant="outline" aria-label={`Revoke TOTP access for ${agent.label}`}
                      onClick={() => void revoke(item.id, agent.id, 'totp')}>Revoke</Button>
                  </div>
                ))}
                <p className="text-[11px] font-normal text-muted-foreground">Changing or removing the setup key clears TOTP access.</p>
              </div>
            )}
            <label className="grid gap-1.5">Hint for agents (optional)
              <Input name="hint" maxLength={500} defaultValue={item?.hint} placeholder="When should agents use this item?" />
            </label>
            <p className="text-[11px] font-normal text-muted-foreground">Keep private details out of the name and hint. All local agents can see them.</p>
          </fieldset>
          <div className="mt-5 flex items-center gap-2 border-t border-border-subtle pt-4">
            {removing && item ? (
              <>
                <span className="mr-auto text-xs">Permanently remove this item?</span>
                <Button type="button" variant="outline" disabled={busy} onClick={() => setRemoving(false)}>Cancel</Button>
                <Button type="button" variant="destructive" disabled={busy} onClick={() => void change(item.id)}>Remove item</Button>
              </>
            ) : (
              <>
                {item && <Button type="button" variant="ghost" className="text-destructive" disabled={busy} onClick={() => setRemoving(true)}><Trash2 />Remove</Button>}
                <Button type="button" variant="outline" className="ml-auto" disabled={busy} onClick={back}>Cancel</Button>
                <Button type="submit" disabled={busy}>{busy ? 'Saving…' : card?.waitForSave ? 'Save and continue' : 'Save'}</Button>
              </>
            )}
          </div>
        </form>
      ) : (
        <>
          <div className="flex items-center gap-2 px-5">
            <div className="relative min-w-0 flex-1">
              <Search size={14} className="absolute top-2.5 left-2.5 text-muted-foreground" aria-hidden="true" />
              <Input type="search" className="pl-8" aria-label="Search Vault" placeholder="Search Vault" value={query} onChange={e => setQuery(e.target.value)} />
            </div>
            <DropdownMenu>
              <DropdownMenuTrigger asChild>
                <Button disabled={!items}>Add item <ChevronDown /></Button>
              </DropdownMenuTrigger>
              <DropdownMenuContent align="end">
                {VAULT_KINDS.map(key => {
                  const { icon: Icon, item } = categories[key]
                  return (
                    <DropdownMenuItem key={key} onSelect={() => setEditor({ kind: key })}>
                      <Icon />{item[0].toUpperCase() + item.slice(1)}
                    </DropdownMenuItem>
                  )
                })}
              </DropdownMenuContent>
            </DropdownMenu>
          </div>
          <div className="flex flex-wrap gap-1 px-5 py-3" role="group" aria-label="Vault categories">
            {(['all', ...VAULT_KINDS] as const).map(key => (
              <Button key={key} size="sm" variant={filter === key ? 'secondary' : 'ghost'} aria-pressed={filter === key} onClick={() => setFilter(key)}>
                {key === 'all' ? 'All' : categories[key].title}
                <span className="font-normal text-muted-foreground tabular-nums">{key === 'all' ? matches.length : matches.filter(i => i.kind === key).length}</span>
              </Button>
            ))}
          </div>
          <div className="mx-5 min-h-0 divide-y divide-border-subtle overflow-y-auto rounded-lg border border-border-subtle">
            {visible.map(row => {
              const Icon = categories[row.kind].icon
              return (
                <button type="button" key={row.id} className="flex w-full cursor-pointer items-center gap-3 px-3.5 py-3 text-left hover:bg-accent focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-inset"
                  onClick={() => setEditor({ kind: row.kind, item: row })}>
                  <span className="grid size-8 shrink-0 place-items-center rounded-lg border bg-inset text-muted-foreground"><Icon size={16} aria-hidden="true" /></span>
                  <span className="grid min-w-0 flex-1 gap-1">
                    <strong className="truncate text-[13px] font-medium">{row.label}</strong>
                    <span className="truncate text-xs text-muted-foreground">{subtitle(row)}</span>
                  </span>
                  <ChevronRight size={15} className="text-muted-foreground" aria-hidden="true" />
                </button>
              )
            })}
            {!visible.length && <p className="py-10 text-center text-xs text-muted-foreground">
              {!items ? (error ? 'Vault unavailable' : 'Opening Vault…') : query ? 'No matching items' : 'No items here yet. Choose Add item to get started.'}
            </p>}
          </div>
          <p className="flex items-center gap-1.5 px-5 py-4 text-[11px] text-muted-foreground">
            <LockKeyhole size={12} aria-hidden="true" /> Encrypted on this device
          </p>
        </>
      )}
    </>
  )
}
