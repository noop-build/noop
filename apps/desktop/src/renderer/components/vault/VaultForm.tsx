import { useId, useState, type ReactNode } from 'react'
import { Dialog } from 'radix-ui'
import { Plus, X } from 'lucide-react'
import { Button } from '@/components/ui/button'
import { Input } from '@/components/ui/input'
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '@/components/ui/select'
import { cn } from '@/lib/utils'
import type { VaultAddress, VaultCard, VaultDraft, VaultItem, VaultKind } from '../../../shared/vault'
import { categories, fieldClass, selectClass } from './model'

const DOTS = '••••••••••••'

export function Field({ label, optional, help, children, className }: {
  label: ReactNode; optional?: boolean; help?: ReactNode; children: ReactNode; className?: string
}) {
  return (
    <label className={cn('grid min-w-0 gap-1.5', className)}>
      <span className="px-1 text-xs text-muted-foreground">
        {label}{optional && <span className="text-muted-foreground"> (Optional)</span>}
      </span>
      {children}
      {help && <span className="px-1 text-xs leading-relaxed text-muted-foreground">{help}</span>}
    </label>
  )
}

export function VaultApiFields({ item, onOriginChange }: {
  item?: Extract<VaultItem, { kind: 'env' }>
  onOriginChange?(value: string): void
}) {
  const authId = useId()
  return (
    <div className="@container">
      <div className="grid gap-4 @min-[380px]:grid-cols-[minmax(0,1fr)_auto]">
        <Field label="Allowed API origin" optional={!onOriginChange}>
          <Input name="origin" required={!!onOriginChange} placeholder="https://api.example.com" spellCheck={false}
            className={fieldClass} defaultValue={item?.origin ?? ''} onChange={event => onOriginChange?.(event.target.value)} />
        </Field>
        <div className="grid min-w-0 gap-1.5">
          <label htmlFor={authId} className="px-1 text-xs text-muted-foreground">Authentication</label>
          <Select name="auth" defaultValue={item?.auth ?? 'bearer'}>
            <SelectTrigger id={authId} className={cn(selectClass, '@min-[380px]:w-52')}><SelectValue /></SelectTrigger>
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

const COUNTRY_CODES = ('AD AE AF AG AI AL AM AO AQ AR AS AT AU AW AX AZ BA BB BD BE BF BG BH BI BJ BL BM BN BO BQ BR BS BT BV BW BY BZ '
  + 'CA CC CD CF CG CH CI CK CL CM CN CO CR CU CV CW CX CY CZ DE DJ DK DM DO DZ EC EE EG EH ER ES ET FI FJ FK FM FO FR GA GB GD GE GF '
  + 'GG GH GI GL GM GN GP GQ GR GS GT GU GW GY HK HM HN HR HT HU ID IE IL IM IN IO IQ IR IS IT JE JM JO JP KE KG KH KI KM KN KP KR KW '
  + 'KY KZ LA LB LC LI LK LR LS LT LU LV LY MA MC MD ME MF MG MH MK ML MM MN MO MP MQ MR MS MT MU MV MW MX MY MZ NA NC NE NF NG NI NL '
  + 'NO NP NR NU NZ OM PA PE PF PG PH PK PL PM PN PR PS PT PW PY QA RE RO RS RU RW SA SB SC SD SE SG SH SI SJ SK SL SM SN SO SR SS ST '
  + 'SV SX SY SZ TC TD TF TG TH TJ TK TL TM TN TO TR TT TV TW TZ UA UG UM US UY UZ VA VC VE VG VI VN VU WF WS YE YT ZA ZM ZW').split(' ')

let countryNames: string[] | undefined
function countries() {
  if (!countryNames) {
    const names = new Intl.DisplayNames(['en'], { type: 'region' })
    countryNames = COUNTRY_CODES.map(code => names.of(code) ?? code).sort((a, b) => a.localeCompare(b))
  }
  return countryNames
}

/** Phones or emails: the first row has the label, extra rows can be removed. */
function MultiField({ label, addLabel, type, values, onChange }: {
  label: string; addLabel: string; type: 'tel' | 'email'; values: string[]; onChange(values: string[]): void
}) {
  return (
    <div className="grid gap-1.5">
      {values.map((value, index) => (
        <div key={index} className="flex items-end gap-1.5">
          <Field label={label} optional className={cn('flex-1', index > 0 && '[&>span:first-child]:sr-only')}>
            <Input type={type} value={value} className={fieldClass} maxLength={type === 'email' ? 320 : 200}
              aria-label={index > 0 ? `${label} ${index + 1}` : undefined}
              onChange={event => onChange(values.map((v, i) => i === index ? event.target.value : v))} />
          </Field>
          {index > 0 && (
            <Button type="button" variant="ghost" size="icon-pill" aria-label={`Remove ${label.toLowerCase()} ${index + 1}`}
              onClick={() => onChange(values.filter((_, i) => i !== index))}><X /></Button>
          )}
        </div>
      ))}
      <Button type="button" variant="ghost" size="pill-sm" className="w-fit px-2 text-muted-foreground"
        onClick={() => onChange([...values, ''])}><Plus />{addLabel}</Button>
    </div>
  )
}

function ContactFields({ item, card, emails, phones, address, setEmails, setPhones, setAddress }: {
  item?: Extract<VaultItem, { kind: 'contact' }>
  card?: VaultCard
  emails: string[]; phones: string[]; address: VaultAddress
  setEmails(v: string[]): void; setPhones(v: string[]): void; setAddress(v: VaultAddress): void
}) {
  const countryId = useId()
  const set = (key: keyof VaultAddress) => (event: { target: { value: string } }) => setAddress({ ...address, [key]: event.target.value })
  const list = countries()
  const options = address.country && !list.includes(address.country) ? [address.country, ...list] : list
  return (
    <>
      <Field label="Full name" optional>
        <Input name="name" className={fieldClass} maxLength={200} defaultValue={item?.name ?? card?.name} />
      </Field>
      <Field label="Address" optional>
        <Input className={fieldClass} value={address.line1} onChange={set('line1')} maxLength={300} autoComplete="off" />
      </Field>
      <Field label="Address line 2" optional>
        <Input className={fieldClass} value={address.line2} onChange={set('line2')} maxLength={300} autoComplete="off" />
      </Field>
      <Field label="City" optional>
        <Input className={fieldClass} value={address.city} onChange={set('city')} maxLength={200} autoComplete="off" />
      </Field>
      <Field label="State or region" optional>
        <Input className={fieldClass} value={address.region} onChange={set('region')} maxLength={200} autoComplete="off" />
      </Field>
      <div className="grid grid-cols-2 gap-3">
        <div className="grid min-w-0 gap-1.5">
          <label htmlFor={countryId} className="px-1 text-xs text-muted-foreground">Country (Optional)</label>
          <Select value={address.country || undefined} onValueChange={country => setAddress({ ...address, country })}>
            <SelectTrigger id={countryId} className={selectClass}><SelectValue placeholder="Choose" /></SelectTrigger>
            <SelectContent className="max-h-72">
              {options.map(name => <SelectItem key={name} value={name}>{name}</SelectItem>)}
            </SelectContent>
          </Select>
        </div>
        <Field label="Postal code" optional>
          <Input className={fieldClass} value={address.postalCode} onChange={set('postalCode')} maxLength={40} autoComplete="off" />
        </Field>
      </div>
      <MultiField label="Phone" addLabel="Add phone" type="tel" values={phones} onChange={setPhones} />
      <MultiField label="Email address" addLabel="Add email" type="email" values={emails} onChange={setEmails} />
    </>
  )
}

/** The add / edit form. `onCancel` returns to the detail view when editing. */
export function VaultForm({ kind, item, card, busy, error, onSubmit, onCancel, onRemove }: {
  kind: VaultKind
  item?: VaultItem
  card?: VaultCard
  busy: boolean
  error: string
  onSubmit(draft: VaultDraft): void
  onCancel(): void
  onRemove?(): void
}) {
  const contact = item?.kind === 'contact' ? item : undefined
  const [emails, setEmails] = useState(() => {
    const first = contact?.email ?? card?.email ?? ''
    return [first, ...(contact?.otherEmails ?? [])]
  })
  const [phones, setPhones] = useState(() => [contact?.phone ?? '', ...(contact?.otherPhones ?? [])])
  const [address, setAddress] = useState<VaultAddress>(() => contact?.addressParts
    ?? { line1: contact?.address ?? '', line2: '', city: '', region: '', postalCode: '', country: '' })
  const login = item?.kind === 'login' ? item : undefined
  const { noun } = categories[kind]

  return (
    <form
      className="flex min-h-0 flex-1 flex-col"
      autoComplete="off"
      onSubmit={event => {
        event.preventDefault()
        if (busy) return
        const data = Object.fromEntries(new FormData(event.currentTarget)) as Record<string, string>
        const draft = { id: item?.id, kind, ...data, removeTotp: data.removeTotp === 'on' } as VaultDraft
        if (kind === 'contact') {
          const clean = (values: string[]) => values.map(value => value.trim()).filter(Boolean)
          const [email = '', ...otherEmails] = clean(emails)
          const [phone = '', ...otherPhones] = clean(phones)
          Object.assign(draft, { email, phone, otherEmails, otherPhones, addressParts: address })
        }
        onSubmit(draft)
      }}
    >
      <header className="flex items-center gap-3 px-6 pt-6 pb-4">
        <Dialog.Title className="min-w-0 flex-1 truncate text-[17px] font-medium">
          {item ? 'Edit' : 'New'} {noun}
        </Dialog.Title>
        {!busy && (
          <Dialog.Close asChild>
            <Button type="button" variant="ghost" size="icon-pill" aria-label="Close"><X /></Button>
          </Dialog.Close>
        )}
      </header>
      <div className="relative min-h-0 flex-1 overflow-y-auto px-6">
        <fieldset className="grid gap-4 pb-6" disabled={busy}>
          <Field label={kind === 'env' ? 'Variable name' : 'Label'} help={kind === 'env' ? undefined : 'Agents can see the label and hints.'}>
            <Input name="label" autoFocus required maxLength={200} className={fieldClass} spellCheck={kind !== 'env'}
              defaultValue={item?.label ?? card?.label}
              placeholder={{ login: 'Work account', passkey: 'Work passkey', contact: 'Home', payment: 'Travel card', env: 'SERVICE_API_KEY' }[kind]} />
          </Field>
          {kind === 'login' && (
            <>
              <Field label="Website">
                <Input name="origin" required className={fieldClass} placeholder="https://example.com" spellCheck={false}
                  defaultValue={login?.origin ?? ''} />
              </Field>
              <Field label="Username or email">
                <Input name="username" required className={fieldClass} spellCheck={false} defaultValue={login?.username ?? ''} />
              </Field>
            </>
          )}
          {kind === 'passkey' && (
            <Field label="Sign-in page" help="A direct HTTPS link without a query or fragment. Requires Google Chrome.">
              <Input name="signInUrl" required maxLength={2048} spellCheck={false} className={fieldClass} placeholder="https://example.com/login"
                defaultValue={item?.kind === 'passkey' ? item.signInUrl : ''} />
            </Field>
          )}
          {kind === 'contact' && (
            <ContactFields item={contact} card={card} emails={emails} phones={phones} address={address}
              setEmails={setEmails} setPhones={setPhones} setAddress={setAddress} />
          )}
          {(kind === 'login' || kind === 'payment' || kind === 'env') && (
            <Field
              label={kind === 'payment' ? 'Card number' : kind === 'env' ? 'Secret value' : 'Password'}
              help={kind === 'login' ? 'You can’t view this password after you save it.' : undefined}
            >
              <Input name="secret" type="password" required={!item} autoComplete="new-password" className={fieldClass}
                inputMode={kind === 'payment' ? 'numeric' : undefined}
                placeholder={item?.kind === 'payment' ? `•••• ${item.last4}` : item ? DOTS : ''} />
            </Field>
          )}
          {kind === 'payment' && (
            <Field label="Expiration date">
              <Input name="expiry" required placeholder="MM/YY" maxLength={5} className={fieldClass}
                defaultValue={item?.kind === 'payment' ? item.expiry : ''} />
            </Field>
          )}
          {kind === 'login' && (
            <div className="grid gap-2">
              <Field label="TOTP setup key" optional help="Noop fills codes for you. Agents never see the key.">
                <Input name="totp" type="password" autoComplete="off" spellCheck={false} maxLength={4096} className={fieldClass}
                  placeholder={login?.hasTotp ? DOTS : 'Base32 key or otpauth:// link'} />
              </Field>
              {login?.hasTotp && (
                <label className="flex items-center gap-2 px-1 text-[13px]">
                  <input type="checkbox" name="removeTotp" className="accent-foreground" />Remove the TOTP setup key on save
                </label>
              )}
            </div>
          )}
          {kind === 'env' && (
            <div className="grid gap-1.5">
              <VaultApiFields item={item?.kind === 'env' ? item : undefined} />
              <p className="px-1 text-xs text-muted-foreground">Leave the origin blank to turn off API requests.</p>
            </div>
          )}
          <Field label="Hints" optional>
            <Input name="hint" maxLength={500} className={fieldClass} defaultValue={item?.hint} placeholder="Tell agents when to use this item" />
          </Field>
        </fieldset>
        <div aria-hidden="true" className="pointer-events-none sticky bottom-0 -mt-6 h-6 bg-linear-to-t from-card to-transparent" />
      </div>
      {error && <p className="px-6 pt-3 text-[13px] text-destructive" role="alert">{error}</p>}
      <footer className="flex items-center gap-2 px-6 pt-4 pb-6">
        {item && onRemove && <Button type="button" variant="soft-destructive" size="pill" disabled={busy} onClick={onRemove}>Remove</Button>}
        <Button type="button" variant="soft" size="pill" className="ml-auto" disabled={busy} onClick={onCancel}>Cancel</Button>
        <Button type="submit" variant="strong" size="pill" disabled={busy}>
          {busy ? 'Saving…' : card?.waitForSave ? 'Save and continue' : `Save ${noun}`}
        </Button>
      </footer>
    </form>
  )
}
