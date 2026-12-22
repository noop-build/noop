import { useCallback, useEffect, useState } from 'react'
import { Check, LockKeyhole, Vault } from 'lucide-react'
import { ipcErrorMessage } from '@noop-build/unified-chat-ui'
import { Button } from '@/components/ui/button'
import { Input } from '@/components/ui/input'
import { Textarea } from '@/components/ui/textarea'
import { vaultApiOrigin, type ContactField, type VaultCard, type VaultDraft } from '../../shared/vault'
import { categories, fieldClass } from './vault/model'
import { VaultDialog } from './vault/VaultDialog'
import { VaultApiFields } from './vault/VaultForm'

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
        <Check size={15} aria-hidden="true" /> Saved to Vault · {card.totpOnly ? 'TOTP' : item[0].toUpperCase() + item.slice(1)}
      </div>
    )
  }
  const direct = kind === 'contact' && !!label && !!(name || email)

  const respond = async (draft?: VaultDraft) => {
    setBusy(true)
    setError('')
    try {
      const api = window.noopDesktop.vault
      if (draft) await api.save(draft, card.id)
      else await api.dismissCard(card.id)
    } catch (cause) {
      setError(ipcErrorMessage(cause, 'Could not update Vault.'))
    } finally {
      setBusy(false)
    }
  }

  const header = (
    <header className="flex items-center gap-2 text-sm font-medium">
      <Vault size={17} className="text-ink-icon" aria-hidden="true" />
      {waitForSave ? 'Save to Vault to continue' : 'Save to Vault?'}
      <span className="ml-auto flex items-center gap-1 text-[11px] font-normal text-muted-foreground">
        <LockKeyhole size={12} aria-hidden="true" /> On this device
      </span>
    </header>
  )
  if (card.api || card.loginOrigin || card.contactFields) {
    return (
      <section aria-label="Save to Vault" className="-mt-4 grid max-w-[540px] gap-4 rounded-2xl border bg-card p-5 text-card-foreground">
        {header}
        <form autoComplete="off" onSubmit={event => {
          event.preventDefault()
          if (busy) return
          const fields = Object.fromEntries(new FormData(event.currentTarget))
          void respond({ kind, hint: '', label, origin: card.loginOrigin, ...fields } as VaultDraft)
        }}>
          <fieldset disabled={busy} className="@container grid min-w-0 gap-4 text-xs">
            {card.loginOrigin ? <LoginRequest card={card} /> : card.contactFields ?
              <ContactRequest card={card} fields={card.contactFields} /> : <ApiKeyRequest card={card} />}
            {error && <p className="text-destructive" role="alert">{error}</p>}
            <div className="flex flex-wrap items-center justify-between gap-2">
              <Button type="button" variant="ghost" size="pill" onClick={() => void respond()}>Dismiss</Button>
              <Button type="submit" variant="strong" size="pill">{busy ? 'Saving…' : 'Save and continue'}</Button>
            </div>
          </fieldset>
        </form>
      </section>
    )
  }
  return (
    <section aria-label="Save to Vault" className="-mt-4 grid max-w-[480px] gap-4 rounded-2xl border bg-card p-5 text-card-foreground">
      {header}
      <div className="flex items-center gap-3 rounded-xl border p-3">
        <span className="grid size-9 shrink-0 place-items-center rounded-[9px] border bg-card text-ink-icon">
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
        <p>{direct ? 'Agents can search the label. Reading contact details requires your permission.' : instructions[kind]}</p>
      </div>
      {error && <p className="text-xs text-destructive" role="alert">{error}</p>}
      <div className="flex flex-wrap items-center justify-end gap-2">
        <Button variant="ghost" size="pill" className="mr-auto" disabled={busy} onClick={() => void respond()}>Dismiss</Button>
        <VaultDialog card={card}>
          <Button variant={direct ? 'soft' : 'strong'} size="pill" disabled={busy}>{direct ? 'Edit' : 'Enter details'}</Button>
        </VaultDialog>
        {direct && <Button variant="strong" size="pill" disabled={busy} onClick={() => void respond({ kind: 'contact', label, hint: '', name, email })}>{waitForSave ? 'Save and continue' : 'Save to Vault'}</Button>}
      </div>
    </section>
  )
}

function AccessChoice({ name, title, once, always }: {
  name: 'loginApproval' | 'totpApproval' | 'contactApproval' | 'apiApproval'
  title: string
  once: string
  always: string
}) {
  return (
    <fieldset className="grid min-w-0 gap-2 @min-[380px]:grid-cols-2">
      <legend className={name === 'apiApproval' ? 'sr-only' : 'mb-2 text-xs text-muted-foreground'}>{title}</legend>
      {(['once', 'always'] as const).map(value => (
        <label key={value} className="flex cursor-pointer items-start gap-2.5 rounded-xl border p-3 text-[13px] transition-colors has-checked:border-foreground/50 has-focus-visible:ring-2 has-focus-visible:ring-ring">
          <input type="radio" name={name} value={value} defaultChecked={value === 'once'} className="mt-0.5 accent-foreground" />
          <span className="font-medium">{value === 'once' ? 'Allow once' : 'Always allow'}
            <span className="mt-1 block text-xs font-normal text-muted-foreground">{value === 'once' ? once : always}</span>
          </span>
        </label>
      ))}
    </fieldset>
  )
}

function LoginRequest({ card }: { card: VaultCard }) {
  const [hasSetup, setHasSetup] = useState(false)
  const bot = card.agent.id.startsWith('bot:')
  const scope = bot ? 'across this bot’s chats' : 'in this chat only'
  return (
    <>
      <p className="font-normal break-words" role="status">
        <strong>{bot ? card.agent.label : 'This chat'}</strong> {card.totpOnly ? <>needs a TOTP code for <strong>{card.label}</strong> on </> : 'wants to sign in to '}
        <strong className="break-all">{card.loginOrigin}</strong>. Noop will submit the form and let the agent continue in this tab.
      </p>
      {!card.totpOnly && (
        <>
          <label className="grid gap-1.5 text-muted-foreground">Label
            <Input className={fieldClass} name="label" required maxLength={200} defaultValue={card.label || card.loginOrigin} />
          </label>
          <div className="grid gap-3 @min-[380px]:grid-cols-2">
            <label className="grid gap-1.5 text-muted-foreground">Username or email
              <Input className={fieldClass} name="username" required maxLength={320} spellCheck={false} />
            </label>
            <label className="grid gap-1.5 text-muted-foreground">Password
              <Input className={fieldClass} name="secret" type="password" autoComplete="new-password" required />
            </label>
          </div>
          <AccessChoice name="loginApproval" title="Password access" once="Only this sign-in."
            always={`Future sign-ins to this account ${scope}.`} />
        </>
      )}
      <label className="grid gap-1.5 text-muted-foreground">TOTP setup key{!card.totpOnly && ' (optional)'}
        <Input className={fieldClass} name="totp" type="password" autoComplete="off" spellCheck={false} maxLength={4096} required={card.totpOnly}
          placeholder="Base32 key or otpauth:// link" onChange={event => setHasSetup(!!event.target.value)} />
      </label>
      {(hasSetup || card.totpOnly) && <AccessChoice name="totpApproval" title="TOTP access" once="One code for this sign-in."
        always={`Future codes for this account ${scope}.`} />}
      <p className="text-[11px] leading-relaxed font-normal text-muted-foreground">
        Passwords, setup keys and codes stay out of chat. Agents can search the label and site.
      </p>
    </>
  )
}

const contactLabels = { name: 'Full name', email: 'Email', phone: 'Phone', address: 'Address' }

function ContactRequest({ card, fields }: { card: VaultCard; fields: ContactField[] }) {
  const bot = card.agent.id.startsWith('bot:')
  return (
    <>
      <p className="font-normal break-words" role="status">
        <strong>{bot ? card.agent.label : 'This chat'}</strong> needs the following contact details. Saving shares them with the agent and resumes this task.
      </p>
      <label className="grid gap-1.5 text-muted-foreground">Label
        <Input className={fieldClass} name="label" required maxLength={200} defaultValue={card.label} placeholder="Work contact" />
      </label>
      {fields.map(field => (
        <label className="grid gap-1.5 text-muted-foreground" key={field}>{contactLabels[field]}
          {field === 'address' ? <Textarea name="address" rows={2} required maxLength={1000} className="rounded-xl px-3.5 py-2 text-sm shadow-none" /> :
            <Input className={fieldClass} name={field} type={field === 'email' ? 'email' : field === 'phone' ? 'tel' : 'text'} required
              maxLength={field === 'email' ? 320 : 200} defaultValue={field === 'phone' ? '' : card[field]} />}
        </label>
      ))}
      <AccessChoice name="contactApproval" title="Contact access" once="Share these fields once."
        always={`Read these fields again ${bot ? 'across this bot’s chats' : 'in this chat only'}.`} />
      <p className="text-[11px] font-normal text-muted-foreground">
        Shared details may appear in chat history. All agents can search the label.
      </p>
    </>
  )
}

function ApiKeyRequest({ card }: { card: VaultCard }) {
  const [site, setSite] = useState('')
  const { api, agent } = card
  if (!api) return null
  const bot = agent.id.startsWith('bot:')
  let origin = ''
  try {
    if (site.trim()) origin = vaultApiOrigin(site)
  } catch {
    // Show the path alone while the user is typing. Main validates the origin on Save.
  }
  return (
    <>
      <p className="font-normal" role="status">
        <strong className="font-semibold break-words">{bot ? agent.label : 'This chat'}</strong> needs an API key. Saving sends the request below and resumes this task.
      </p>
      <div className="grid gap-3 @min-[380px]:grid-cols-2">
        <label className="grid gap-1.5 text-muted-foreground">Variable name
          <Input className={fieldClass} name="label" required maxLength={200} defaultValue={card.label} placeholder="SERVICE_API_KEY" spellCheck={false} />
        </label>
        <label className="grid gap-1.5 text-muted-foreground">Secret value
          <Input className={fieldClass} name="secret" type="password" autoComplete="new-password" required placeholder="Enter API key" />
        </label>
      </div>
      <VaultApiFields onOriginChange={setSite} />
      <div className="grid min-w-0 gap-1.5 rounded-xl border px-3.5 py-3">
        <code className="break-all" dir="ltr">{api.method} {origin ? new URL(api.path, origin).href : api.path}</code>
        {api.body && <pre className="max-h-32 overflow-auto font-normal break-all whitespace-pre-wrap" dir="ltr">{api.body}</pre>}
      </div>
      <AccessChoice name="apiApproval" title="Access to this key on this origin" once="Only this request."
        always={`All GET and POST requests on this origin ${bot ? 'across this bot’s chats' : 'in this chat only'}.`} />
      <p className="text-[11px] leading-relaxed font-normal text-muted-foreground">
        The service receives the key. The agent sees the response. Calls may change data or incur charges.
      </p>
    </>
  )
}
