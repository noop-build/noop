import { useCallback, useEffect, useRef, useState, type ReactNode } from 'react'
import { ChevronDown, ChevronRight, Search } from 'lucide-react'
import { ipcErrorMessage } from '@noop-build/unified-chat-ui'
import { Button } from '@/components/ui/button'
import { DropdownMenu, DropdownMenuContent, DropdownMenuItem, DropdownMenuTrigger } from '@/components/ui/dropdown-menu'
import { cn } from '@/lib/utils'
import type { VaultItem, VaultKind } from '../../shared/vault'
import { ItemTile, KIND_ORDER, LinkMark, categories, itemSubtitle, itemTitle, sortItems } from './vault/model'
import { DialogShell, ItemViews, type ItemView } from './vault/VaultDialog'
import { LinkPage, useLinkWallet } from './vault/LinkWallet'

const emptyTitles: Record<VaultKind | 'all', string> = {
  all: 'Nothing saved yet',
  login: 'No logins yet',
  payment: 'No cards yet',
  contact: 'No contact info yet',
  env: 'No env secrets yet',
  passkey: 'No passkeys yet',
}

const LINK_TEXT = 'link pay from your link wallet'

function rowClass(twoLines: boolean) {
  return cn(
    'flex w-full items-center gap-3.5 rounded-2xl px-3.5 text-left transition-colors outline-none hover:bg-accent focus-visible:ring-2 focus-visible:ring-ring',
    twoLines ? 'h-[58px]' : 'h-11',
  )
}

function RowText({ title, subtitle }: { title: string; subtitle?: string }) {
  return (
    <span className="grid min-w-0 flex-1">
      <span className="truncate text-sm text-foreground">{title}</span>
      {subtitle && <span className="truncate text-[13px] text-muted-foreground">{subtitle}</span>}
    </span>
  )
}

function ListBox({ children, label }: { children: ReactNode; label?: string }) {
  return <div role="group" aria-label={label} className="grid grid-cols-[minmax(0,1fr)] rounded-3xl border bg-card p-1.5">{children}</div>
}

function Message({ title, hint, children }: { title: string; hint?: string; children?: ReactNode }) {
  return (
    <div className="grid justify-items-center gap-1 px-6 py-12 text-center">
      <p className="text-sm font-medium text-foreground">{title}</p>
      {hint && <p className="text-[13px] text-muted-foreground">{hint}</p>}
      {children}
    </div>
  )
}

export function VaultSection() {
  const [items, setItems] = useState<VaultItem[] | null>(null)
  const [error, setError] = useState('')
  const [filter, setFilter] = useState<VaultKind | 'all'>('all')
  const [query, setQuery] = useState('')
  const [searching, setSearching] = useState(false)
  const [view, setView] = useState<ItemView | 'link' | null>(null)
  const [busy, setBusy] = useState(false)
  const searchButton = useRef<HTMLButtonElement>(null)
  const addButton = useRef<HTMLButtonElement>(null)
  const returnTo = useRef<HTMLElement | null>(null)
  const refocusSearch = useRef(false)
  const wallet = useLinkWallet()

  const load = useCallback(() => {
    setError('')
    setItems(null)
    window.noopDesktop.vault.list().then(setItems, cause => setError(ipcErrorMessage(cause, 'Could not open Vault.')))
  }, [])
  useEffect(load, [load])
  useEffect(() => {
    if (!searching && refocusSearch.current) {
      refocusSearch.current = false
      searchButton.current?.focus()
    }
  }, [searching])

  const needle = query.trim().toLowerCase()
  const matches = sortItems((items ?? []).filter(item => {
    const details = item.kind === 'contact'
      ? [item.name, item.email, item.phone, item.address, ...(item.otherEmails ?? []), ...(item.otherPhones ?? [])]
      : [itemSubtitle(item)]
    return [itemTitle(item), item.hint, ...details].some(value => value?.toLowerCase().includes(needle))
  }))
  const linkConnected = wallet.status.state === 'connected'
  const linkMatches = LINK_TEXT.includes(needle)
  const count = (kind: VaultKind | 'all') =>
    matches.filter(item => kind === 'all' || item.kind === kind).length
    + (linkConnected && linkMatches && (kind === 'all' || kind === 'payment') ? 1 : 0)

  const openView = (next: ItemView | 'link', from: HTMLElement | null) => {
    returnTo.current = from
    setView(next)
  }
  const closeSearch = () => {
    setQuery('')
    setSearching(false)
  }

  const rows: ReactNode[] = []
  for (const kind of filter === 'all' ? KIND_ORDER : [filter]) {
    const group = matches.filter(item => item.kind === kind).map(item => (
      <div key={item.id}>
        <button type="button" className={rowClass(!!itemSubtitle(item))} onClick={event => openView({ mode: 'detail', id: item.id }, event.currentTarget)}>
          <ItemTile item={item} />
          <RowText title={itemTitle(item)} subtitle={itemSubtitle(item)} />
          <ChevronRight size={16} className="shrink-0 text-muted-foreground" aria-hidden="true" />
        </button>
      </div>
    ))
    if (kind === 'payment' && linkConnected && linkMatches) {
      group.push(
        <div key="link">
          <button type="button" className={rowClass(true)} onClick={event => openView('link', event.currentTarget)}>
            <LinkMark />
            <RowText title="Link" subtitle="Pay from your Link wallet" />
            <span className="shrink-0 text-[13px] text-muted-foreground">Manage</span>
          </button>
        </div>,
      )
    }
    if (group.length && filter === 'all' && needle) {
      rows.push(<h3 key={`h-${kind}`} className="px-3.5 pt-3 pb-1 text-xs text-muted-foreground first:pt-2">{categories[kind].title}</h3>)
    }
    rows.push(...group)
  }

  return (
    <div className="grid grid-cols-[minmax(0,1fr)] gap-4">
      <div className="flex min-w-0 items-center gap-2">
        {searching ? (
          <div className="flex h-9 min-w-0 flex-1 items-center gap-2 rounded-full border bg-card px-3.5 focus-within:border-faint">
            <Search size={16} className="shrink-0 text-muted-foreground" aria-hidden="true" />
            <input
              autoFocus
              type="search"
              aria-label="Search Vault"
              placeholder="Search Vault"
              value={query}
              onChange={event => setQuery(event.target.value)}
              onKeyDown={event => {
                if (event.key === 'Escape') {
                  event.preventDefault()
                  refocusSearch.current = true
                  closeSearch()
                }
              }}
              onBlur={() => { if (!query.trim()) closeSearch() }}
              className="min-w-0 flex-1 bg-transparent text-sm text-foreground outline-none placeholder:text-muted-foreground [&::-webkit-search-cancel-button]:hidden"
            />
          </div>
        ) : (
          <div className="relative min-w-0 flex-1 after:pointer-events-none after:absolute after:inset-y-0 after:right-0 after:w-4 after:bg-linear-to-r after:from-transparent after:to-background">
          <div
            role="group"
            aria-label="Vault categories"
            className="flex gap-0.5 overflow-x-auto pr-3 [scrollbar-width:none]"
          >
            {(['all', ...KIND_ORDER] as const).map(key => {
              const selected = filter === key
              return (
                <button
                  key={key}
                  type="button"
                  aria-pressed={selected}
                  onClick={() => setFilter(key)}
                  className={cn(
                    'flex h-8 shrink-0 items-center gap-1.5 rounded-full px-2.5 text-[13px] whitespace-nowrap transition-colors outline-none focus-visible:ring-2 focus-visible:ring-ring',
                    selected ? 'bg-border text-foreground' : 'text-muted-foreground hover:text-foreground',
                  )}
                >
                  {key === 'all' ? 'All' : categories[key].title}
                  <span className="tabular-nums">{count(key)}</span>
                </button>
              )
            })}
          </div>
          </div>
        )}
        {!searching && (
          <Button ref={searchButton} type="button" variant="outline" size="icon-pill" aria-label="Search Vault"
            className="bg-card text-muted-foreground shadow-none" onClick={() => setSearching(true)}>
            <Search />
          </Button>
        )}
        <DropdownMenu modal={false}>
          <DropdownMenuTrigger asChild>
            <Button ref={addButton} type="button" variant="strong" size="pill" disabled={!items}>Add item<ChevronDown /></Button>
          </DropdownMenuTrigger>
          <DropdownMenuContent align="end" className="min-w-44 rounded-xl p-1">
            {KIND_ORDER.map(kind => {
              const { icon: Icon, menu } = categories[kind]
              return (
                <DropdownMenuItem key={kind} className="h-9 rounded-lg text-[13px]" onSelect={() => openView({ mode: 'form', kind }, addButton.current)}>
                  <Icon />{menu}
                </DropdownMenuItem>
              )
            })}
          </DropdownMenuContent>
        </DropdownMenu>
      </div>

      <ListBox label={filter === 'all' ? 'Vault items' : categories[filter].title}>
        {!items ? (
          error ? (
            <Message title="Vault didn’t open" hint={error}>
              <Button type="button" variant="soft" size="pill-sm" className="mt-3" onClick={load}>Try again</Button>
            </Message>
          ) : (
            <div aria-busy="true" aria-label="Loading Vault">
              {[0, 1, 2].map(index => (
                <div key={index} className="flex h-[58px] items-center gap-3.5 px-3.5">
                  <span className="size-7 animate-pulse rounded-[7px] bg-accent motion-reduce:animate-none" />
                  <span className="grid flex-1 gap-2">
                    <span className="h-3 w-40 animate-pulse rounded-full bg-accent motion-reduce:animate-none" />
                    <span className="h-2.5 w-28 animate-pulse rounded-full bg-accent motion-reduce:animate-none" />
                  </span>
                </div>
              ))}
            </div>
          )
        ) : rows.length ? rows : needle ? (
          <Message title={`No results for “${query.trim()}”`} />
        ) : (
          <Message title={emptyTitles[filter]} hint="Use Add item to save one." />
        )}
      </ListBox>

      {filter === 'payment' && !linkConnected && linkMatches && (
        <section aria-labelledby="vault-payment-accounts" className="grid gap-2">
          <h3 id="vault-payment-accounts" className="px-1 pt-2 text-xs text-muted-foreground">Payment accounts</h3>
          <ListBox>
            <div className="flex h-[58px] items-center gap-3.5 px-3.5">
              <LinkMark />
              <RowText title="Link" subtitle="Pay with your Link account" />
              <Button type="button" variant="strong" size="pill-sm" onClick={event => {
                openView('link', event.currentTarget)
                if (wallet.status.state === 'disconnected') void wallet.connect()
              }}>
                Connect
              </Button>
            </div>
          </ListBox>
        </section>
      )}

      <p className="px-1 pt-2 text-xs text-muted-foreground">Encrypted on this device. Agents can find items by name, site and hint, but never see passwords, card numbers or keys.</p>

      <DialogShell open={view !== null} onOpenChange={value => { if (!value) setView(null) }} busy={busy}
        wide={view === 'link'} description={view === 'link'}
        returnFocus={() => returnTo.current?.isConnected ? returnTo.current : addButton.current}>
        {view === 'link' ? (
          <LinkPage wallet={wallet} close={() => setView(null)} />
        ) : view && items ? (
          <ItemViews view={view} items={items} setView={setView} setItems={setItems} close={() => setView(null)}
            onSaved={kind => { if (filter !== 'all') setFilter(kind) }} busy={busy} setBusy={setBusy} />
        ) : null}
      </DialogShell>
    </div>
  )
}
