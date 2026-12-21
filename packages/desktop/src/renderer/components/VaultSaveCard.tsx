import { useCallback, useEffect, useState } from 'react'
import { Check, LockKeyhole, Vault } from 'lucide-react'
import { ipcErrorMessage } from '@noop-build/unified-chat-ui'
import { Button } from '@/components/ui/button'
import { Card } from '@/components/ui/card'
import type { VaultCard } from '../../shared/vault'
import { VaultDialog, categories } from './VaultSection'

// Only Desktop's verified suggestions can render cards. Never interpret assistant text or shell output.
export function useVaultCards() {
  const [cards, setCards] = useState<VaultCard[]>([])
  useEffect(() => {
    const api = window.noopDesktop.vault
    let initial = true
    const unsubscribe = api.onCardsChanged(next => {
      initial = false
      setCards(next)
    })
    void api.cards().then(next => { if (initial) setCards(next) })
    return () => {
      initial = false
      unsubscribe()
    }
  }, [])
  return useCallback(({ threadId, turnId }: { threadId: string; turnId: string }) => cards
    .filter(card => card.threadId === threadId && card.turnId === turnId)
    .map(card => <VaultSaveCard key={card.id} card={card} />), [cards])
}

const instructions = {
  contact: 'Enter contact details in the local form. You choose which fields an agent can read.',
  login: 'Enter your password and optional TOTP setup key locally. They stay out of chat.',
  passkey: 'Add the sign-in page for a system passkey. Your private key stays with your provider.',
  env: 'Enter your API key locally and choose which site can use it. The key stays out of chat.',
  payment: 'Enter the card number and expiration date locally. You approve each fill and submit payment yourself.',
}

function VaultSaveCard({ card }: { card: VaultCard }) {
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')
  const { kind, label, name, email, waitForSave } = card
  const { icon: Icon, title, item } = categories[kind]
  if (card.status === 'saved') {
    return (
      <div className="-mt-4 flex items-center gap-2 text-xs text-muted-foreground" role="status">
        <Check size={15} aria-hidden="true" /> Saved to Vault · {item[0].toUpperCase() + item.slice(1)}
      </div>
    )
  }
  const direct = kind === 'contact' && !!label && !!(name || email)

  const respond = async (action: 'save' | 'dismiss') => {
    setBusy(true)
    setError('')
    try {
      const api = window.noopDesktop.vault
      if (action === 'save') await api.save({ kind: 'contact', label, hint: '', name, email }, card.id)
      else await api.dismissCard(card.id)
    } catch (cause) {
      setError(ipcErrorMessage(cause, 'Could not update Vault.'))
    } finally {
      setBusy(false)
    }
  }

  return (
    <Card as="section" aria-label="Save to Vault" className="-mt-4 max-w-[480px] gap-3 rounded-xl">
      <header className="flex items-center gap-2 text-[13px] font-semibold">
        <Vault size={17} className="text-primary" aria-hidden="true" />
        {waitForSave ? 'Save to Vault to continue' : 'Save to Vault?'}
        <span className="ml-auto flex items-center gap-1 text-[11px] font-normal text-muted-foreground">
          <LockKeyhole size={12} aria-hidden="true" /> On this device
        </span>
      </header>
      <div className="flex items-center gap-3 rounded-lg border border-border-subtle bg-inset p-3">
        <span className="grid size-9 shrink-0 place-items-center rounded-lg border bg-card">
          <Icon size={18} aria-hidden="true" />
        </span>
        <div className="grid min-w-0 gap-0.5 text-xs break-words text-muted-foreground">
          <span>{title}</span>
          {label && <strong className="text-[13px] font-medium text-foreground">{label}</strong>}
          {name && <span>{name}</span>}
          {email && <span>{email}</span>}
        </div>
      </div>
      <div className="space-y-1 text-xs leading-relaxed text-muted-foreground">
        {waitForSave && <p role="status" className="font-medium text-foreground">Your agent is waiting. Saving resumes this task automatically.</p>}
        <p>{direct ? 'Agents can search the item name. Reading contact details requires your permission.' : instructions[kind]}</p>
      </div>
      {error && <p className="text-xs text-destructive" role="alert">{error}</p>}
      <div className="flex flex-wrap items-center justify-end gap-2">
        <Button variant="ghost" className="mr-auto" disabled={busy} onClick={() => void respond('dismiss')}>Dismiss</Button>
        <VaultDialog card={card}>
          <Button variant={direct ? 'outline' : 'default'} disabled={busy}>{direct ? 'Edit' : 'Enter details'}</Button>
        </VaultDialog>
        {direct && <Button disabled={busy} onClick={() => void respond('save')}>{waitForSave ? 'Save and continue' : 'Save to Vault'}</Button>}
      </div>
    </Card>
  )
}
