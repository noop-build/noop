import { Plus, X } from 'lucide-react'
import type { ReactNode } from 'react'
import { Button } from '@/components/ui/button'
import { Input } from '@/components/ui/input'
import { Switch } from '@/components/ui/switch'
import { cn } from '@/lib/utils'
import { normalizeHeaderValue, type ServerStatus } from './mcp-servers-model'

/** One env variable or header being edited. `configured`: a secret value is saved; `saved`: it is still shown as "Saved". */
export type KvRow = { id: string; key: string; value: string; secret: boolean; configured: boolean; saved: boolean }

let rowSeq = 0
export function newKvRow(fields: Partial<KvRow> = {}): KvRow {
  rowSeq += 1
  return { id: `kv-${rowSeq}`, key: '', value: '', secret: false, configured: false, saved: false, ...fields }
}

/** A saved value that was not replaced (or was replaced with nothing) is `null`: keep the saved one. */
function rowValue(row: KvRow): string | null {
  return row.saved || (row.configured && row.value === '') ? null : row.value
}

function filled(rows: readonly KvRow[]) {
  return rows.filter((row) => row.key.trim() !== '')
}

export function envFromRows(rows: readonly KvRow[]): { env: Record<string, string | null>; secretEnvKeys: string[] } {
  const env: Record<string, string | null> = {}
  const secretEnvKeys: string[] = []
  for (const row of filled(rows)) {
    const key = row.key.trim()
    env[key] = rowValue(row)
    if (row.secret) secretEnvKeys.push(key)
  }
  return { env, secretEnvKeys }
}

export function headersFromRows(rows: readonly KvRow[]): Record<string, string | null> {
  const headers: Record<string, string | null> = {}
  for (const row of filled(rows)) {
    const value = rowValue(row)
    // An empty header (e.g. GitHub's Authorization row left blank) would only make the server refuse Noop.
    if (value !== null && value.trim() === '') continue
    headers[row.key.trim()] =value === null ? null : normalizeHeaderValue(row.key, value)
  }
  return headers
}

export function KvRowsEditor({
  label,
  rows,
  kind,
  disabled,
  onChange,
}: {
  label: string
  rows: readonly KvRow[]
  /** Headers are always secret; env rows get a "secret" switch. */
  kind: 'env' | 'header'
  disabled?: boolean
  onChange: (rows: KvRow[]) => void
}) {
  const patch = (id: string, fields: Partial<KvRow>) =>
    onChange(rows.map((row) => (row.id === id ? { ...row, ...fields } : row)))
  return (
    <fieldset className="grid gap-1.5" disabled={disabled}>
      <legend className="mb-1.5 text-[11px] font-medium text-muted-foreground">{label}</legend>
      {rows.map((row) => {
        const secret = kind === 'header' || row.secret
        return (
          <div
            key={row.id}
            className={cn(
              'grid items-center gap-1.5',
              kind === 'env' ? 'grid-cols-[minmax(0,2fr)_minmax(0,3fr)_auto_auto]' : 'grid-cols-[minmax(0,2fr)_minmax(0,3fr)_auto]'
            )}
          >
            <Input
              aria-label={kind === 'env' ? 'Variable name' : 'Header name'}
              placeholder={kind === 'env' ? 'NAME' : 'Header'}
              value={row.key}
              className="font-mono"
              onChange={(event) => patch(row.id, { key: event.target.value })}
            />
            {row.saved ? (
              <div className="flex h-8 items-center justify-between gap-2 rounded-md border border-dashed border-input px-2.5 text-xs text-muted-foreground">
                <span>Saved</span>
                <Button
                  type="button"
                  variant="ghost"
                  size="xs"
                  onClick={() => patch(row.id, { saved: false, value: '' })}
                >
                  Replace
                </Button>
              </div>
            ) : (
              <Input
                aria-label={kind === 'env' ? `Value of ${row.key || 'variable'}` : `Value of ${row.key || 'header'}`}
                placeholder="Value"
                type={secret ? 'password' : 'text'}
                autoComplete="off"
                value={row.value}
                className="font-mono"
                onChange={(event) => patch(row.id, { value: event.target.value })}
              />
            )}
            {kind === 'env' ? (
              <label className="flex items-center gap-1.5 text-[11px] text-muted-foreground">
                <Switch
                  checked={row.secret}
                  // A saved secret's value is unknown here, so it cannot become a plain value.
                  disabled={row.saved}
                  aria-label={`Keep ${row.key || 'this value'} secret`}
                  onCheckedChange={(checked) => patch(row.id, { secret: checked })}
                />
                secret
              </label>
            ) : null}
            <Button
              type="button"
              variant="ghost"
              size="icon-xs"
              aria-label={`Remove ${row.key || 'row'}`}
              onClick={() => onChange(rows.filter((entry) => entry.id !== row.id))}
            >
              <X aria-hidden="true" />
            </Button>
          </div>
        )
      })}
      <div>
        <Button
          type="button"
          variant="ghost"
          size="xs"
          onClick={() => onChange([...rows, newKvRow({ secret: kind === 'header' })])}
        >
          <Plus aria-hidden="true" />
          {kind === 'env' ? 'Add variable' : 'Add header'}
        </Button>
      </div>
    </fieldset>
  )
}

const STATUS_TEXT: Record<ServerStatus['kind'], string | null> = {
  checking: 'Checking…',
  none: null,
  signed_in: 'Signed in',
  needs_sign_in: 'Needs sign-in',
  command_not_found: 'Command not found',
  unreachable: "Can't reach",
}

export function StatusText({ status }: { status: ServerStatus }) {
  const text = STATUS_TEXT[status.kind]
  if (!text) return null
  return (
    <span
      className="flex items-center gap-1.5 whitespace-nowrap text-[11px] text-muted-foreground"
      title={status.kind === 'unreachable' ? status.detail : undefined}
    >
      <span
        aria-hidden="true"
        className={cn(
          'size-1.5 shrink-0 rounded-full',
          status.kind === 'signed_in' && 'bg-success',
          status.kind === 'needs_sign_in' && 'bg-warning',
          (status.kind === 'command_not_found' || status.kind === 'unreachable') && 'bg-destructive',
          status.kind === 'checking' && 'bg-muted-foreground/50'
        )}
      />
      {text}
    </span>
  )
}

export function Block({ title, children, className }: { title: string; children: ReactNode; className?: string }) {
  return (
    <section className={cn('grid gap-2.5 rounded-lg border bg-card p-3.5', className)}>
      <h3 className="text-xs font-semibold text-foreground">{title}</h3>
      {children}
    </section>
  )
}

export function FieldLabel({ htmlFor, children }: { htmlFor: string; children: ReactNode }) {
  return (
    <label htmlFor={htmlFor} className="text-[11px] font-medium text-muted-foreground">
      {children}
    </label>
  )
}

export function FieldError({ children }: { children: ReactNode }) {
  if (!children) return null
  return (
    <p className="text-[11px] text-destructive" role="alert">
      {children}
    </p>
  )
}
