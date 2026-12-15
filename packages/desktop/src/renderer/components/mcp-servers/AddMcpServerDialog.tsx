import { ChevronLeft, Loader2, X } from 'lucide-react'
import { Dialog as DialogPrimitive } from 'radix-ui'
import { useEffect, useState } from 'react'
import { Button } from '@/components/ui/button'
import { Input } from '@/components/ui/input'
import { Textarea } from '@/components/ui/textarea'
import type { McpPasteCandidate } from '../../../core/mcp-servers/paste-parser'
import type { HostMcpServerInput } from '../../../core/mcp-servers/store'
import { hostMcpErrorCode } from '../../../shared/host-mcp-ipc'
import { announceMcpChange } from './change-notices'
import { errorText, joinArgs, pasteRefusalText, saveErrorText, splitArgs } from './mcp-servers-model'
import { FieldError, FieldLabel, KvRowsEditor, envFromRows, headersFromRows, newKvRow, type KvRow } from './parts'
import type { McpSignIn } from './useMcpSignIn'

type Draft = { name: string; kind: 'http' | 'stdio'; url: string; command: string; args: string; rows: KvRow[] }

function httpDraft(name: string, url: string, headerKeys: string[] = []): Draft {
  return { name, kind: 'http', url, command: '', args: '', rows: headerKeys.map((key) => newKvRow({ key, secret: true })) }
}

const CATALOG: Array<{ label: string; draft: () => Draft }> = [
  { label: 'Linear', draft: () => httpDraft('linear', 'https://mcp.linear.app/mcp') },
  { label: 'Notion', draft: () => httpDraft('notion', 'https://mcp.notion.com/mcp') },
  { label: 'Sentry', draft: () => httpDraft('sentry', 'https://mcp.sentry.dev/mcp') },
  { label: 'Atlassian', draft: () => httpDraft('atlassian', 'https://mcp.atlassian.com/v1/mcp') },
  { label: 'Context7', draft: () => httpDraft('context7', 'https://mcp.context7.com/mcp') },
  { label: 'GitHub', draft: () => httpDraft('github', 'https://api.githubcopilot.com/mcp/', ['Authorization']) },
  {
    label: 'Playwright',
    draft: () => ({ name: 'playwright', kind: 'stdio', url: '', command: 'npx', args: '@playwright/mcp@latest', rows: [] }),
  },
]

function candidateDraft(candidate: McpPasteCandidate): Draft {
  const transport = candidate.transport
  if (transport.type === 'http') {
    return {
      ...httpDraft(candidate.name, transport.url),
      rows: Object.entries(transport.headers).map(([key, value]) => newKvRow({ key, value, secret: true })),
    }
  }
  return {
    name: candidate.name,
    kind: 'stdio',
    url: '',
    command: transport.command,
    args: joinArgs(transport.args),
    rows: Object.entries(transport.env).map(([key, value]) => newKvRow({ key, value })),
  }
}

function draftInput(draft: Draft): HostMcpServerInput {
  const name = draft.name.trim()
  if (draft.kind === 'http') return { name, transport: { type: 'http', url: draft.url.trim(), headers: headersFromRows(draft.rows) } }
  return { name, transport: { type: 'stdio', command: draft.command.trim(), args: splitArgs(draft.args), ...envFromRows(draft.rows) } }
}

function candidateInput(candidate: McpPasteCandidate): HostMcpServerInput {
  return draftInput(candidateDraft(candidate))
}

function candidateAddress(candidate: McpPasteCandidate): string {
  const transport = candidate.transport
  return transport.type === 'http' ? transport.url : [transport.command, joinArgs(transport.args)].filter(Boolean).join(' ')
}

type Step =
  | { kind: 'pick' }
  | { kind: 'form'; draft: Draft }
  | { kind: 'choose'; candidates: McpPasteCandidate[]; picked: boolean[] }
  | { kind: 'sign-in'; serverId: string; name: string }

export function AddMcpServerDialog({
  open,
  signIn,
  onClose,
}: {
  open: boolean
  signIn: McpSignIn
  onClose: () => void
}) {
  const [step, setStep] = useState<Step>({ kind: 'pick' })
  const [paste, setPaste] = useState('')
  const [pasteError, setPasteError] = useState<string | null>(null)
  const [busy, setBusy] = useState(false)
  const [nameError, setNameError] = useState<string | null>(null)
  const [error, setError] = useState<string | null>(null)

  useEffect(() => {
    if (!open) return
    setStep({ kind: 'pick' })
    setPaste('')
    setPasteError(null)
    setBusy(false)
    setNameError(null)
    setError(null)
  }, [open])

  // Close once the sign-in that followed the add succeeds.
  const signInStep = step.kind === 'sign-in' ? step : null
  useEffect(() => {
    if (signInStep && signIn.outcome?.serverId === signInStep.serverId && signIn.outcome.ok) onClose()
  }, [signIn.outcome, signInStep, onClose])

  const close = () => {
    if (signInStep && signIn.pendingServerId === signInStep.serverId) signIn.cancel()
    onClose()
  }

  const readPaste = async () => {
    setBusy(true)
    setPasteError(null)
    try {
      const result = await window.noopDesktop.mcpServers.parsePaste(paste)
      if (!result.ok) {
        setPasteError(pasteRefusalText(result.code))
      } else if (result.candidates.length === 1) {
        setStep({ kind: 'form', draft: candidateDraft(result.candidates[0]!) })
      } else if (result.candidates.length > 1) {
        setStep({ kind: 'choose', candidates: result.candidates, picked: result.candidates.map(() => true) })
      }
    } catch (caught) {
      setPasteError(errorText(caught, "Noop couldn't read that."))
    } finally {
      setBusy(false)
    }
  }

  const addDraft = async (draft: Draft) => {
    setBusy(true)
    setNameError(null)
    setError(null)
    try {
      const { server, needsSignIn } = await window.noopDesktop.mcpServers.add(draftInput(draft))
      announceMcpChange(`Added ${server.name}`)
      if (!needsSignIn) {
        onClose()
        return
      }
      setStep({ kind: 'sign-in', serverId: server.id, name: server.name })
      await signIn.start(server.id, server.name)
    } catch (caught) {
      const code = hostMcpErrorCode(caught)
      if (code === 'mcp_server_name_taken' || code === 'mcp_server_name_invalid') setNameError(saveErrorText(code))
      else setError(errorText(caught, 'Could not add the connector.'))
    } finally {
      setBusy(false)
    }
  }

  const addPicked = async (candidates: McpPasteCandidate[]) => {
    setBusy(true)
    setError(null)
    const failures: string[] = []
    let added = 0
    for (const candidate of candidates) {
      try {
        await window.noopDesktop.mcpServers.add(candidateInput(candidate))
        added += 1
      } catch (caught) {
        failures.push(`${candidate.name}: ${errorText(caught, 'Could not add the connector.')}`)
      }
    }
    if (added > 0) announceMcpChange(added === 1 ? 'Added 1 connector' : `Added ${added} connectors`)
    setBusy(false)
    if (failures.length === 0) onClose()
    else setError(failures.join('\n'))
  }

  return (
    <DialogPrimitive.Root
      open={open}
      onOpenChange={(next) => {
        if (!next && !busy) close()
      }}
    >
      <DialogPrimitive.Portal>
        <DialogPrimitive.Overlay className="fixed inset-0 z-50 bg-black/55 backdrop-blur-[1px]" />
        <DialogPrimitive.Content
          data-testid="mcp-add-dialog"
          className="fixed top-1/2 left-1/2 z-50 flex max-h-[min(720px,calc(100vh-48px))] w-[min(560px,calc(100vw-32px))] -translate-x-1/2 -translate-y-1/2 flex-col rounded-xl border border-border bg-card text-card-foreground shadow-2xl outline-none"
        >
          <div className="flex items-start justify-between gap-3 border-b border-border-subtle px-5 pt-5 pb-4">
            <DialogPrimitive.Title className="text-sm font-semibold text-foreground">Add a connector</DialogPrimitive.Title>
            <DialogPrimitive.Description className="sr-only">
              Pick an app, or paste the details of an MCP server to add it to Noop.
            </DialogPrimitive.Description>
            <DialogPrimitive.Close asChild>
              <Button type="button" variant="ghost" size="icon-xs" aria-label="Close" disabled={busy}>
                <X className="size-4" />
              </Button>
            </DialogPrimitive.Close>
          </div>

          <div className="min-h-0 flex-1 overflow-y-auto px-5 py-4">
            {step.kind === 'pick' ? (
              <div className="grid gap-4">
                <div className="flex flex-wrap gap-1.5" aria-label="Connectors">
                  {CATALOG.map((entry) => (
                    <Button
                      key={entry.label}
                      type="button"
                      variant="outline"
                      size="sm"
                      onClick={() => setStep({ kind: 'form', draft: entry.draft() })}
                    >
                      {entry.label}
                    </Button>
                  ))}
                </div>
                <form
                  className="grid gap-1.5"
                  onSubmit={(event) => {
                    event.preventDefault()
                    void readPaste()
                  }}
                >
                  <FieldLabel htmlFor="mcp-add-paste">Custom connector</FieldLabel>
                  <Textarea
                    id="mcp-add-paste"
                    rows={4}
                    value={paste}
                    className="max-h-60 font-mono"
                    placeholder="Paste a URL, a command, an mcpServers block, or a claude mcp add / codex mcp add line"
                    onChange={(event) => {
                      setPaste(event.target.value)
                      setPasteError(null)
                    }}
                    onKeyDown={(event) => {
                      if (event.key === 'Enter' && (event.metaKey || event.ctrlKey)) {
                        event.preventDefault()
                        void readPaste()
                      }
                    }}
                  />
                  <p className="min-h-4 text-[11px] text-destructive" role="alert">
                    {pasteError}
                  </p>
                  <div className="flex justify-end">
                    <Button type="submit" size="sm" disabled={busy || !paste.trim()}>
                      {busy ? <Loader2 className="animate-spin" aria-hidden="true" /> : null}
                      Continue
                    </Button>
                  </div>
                </form>
              </div>
            ) : step.kind === 'form' ? (
              <DraftForm
                draft={step.draft}
                busy={busy}
                nameError={nameError}
                error={error}
                onChange={(draft) => setStep({ kind: 'form', draft })}
                onBack={() => setStep({ kind: 'pick' })}
                onSubmit={() => void addDraft(step.draft)}
              />
            ) : step.kind === 'choose' ? (
              <form
                className="grid gap-3"
                onSubmit={(event) => {
                  event.preventDefault()
                  void addPicked(step.candidates.filter((_, index) => step.picked[index]))
                }}
              >
                <fieldset className="grid gap-2" disabled={busy}>
                  <legend className="sr-only">Connectors to add</legend>
                  {step.candidates.map((candidate, index) => (
                    <label key={`${candidate.name}-${index}`} className="flex min-w-0 items-start gap-2 text-xs">
                      <input
                        type="checkbox"
                        className="mt-0.5 size-3.5 shrink-0 accent-primary"
                        checked={step.picked[index]}
                        onChange={(event) =>
                          setStep({
                            ...step,
                            picked: step.picked.map((value, at) => (at === index ? event.target.checked : value)),
                          })
                        }
                      />
                      <span className="grid min-w-0">
                        <span className="font-medium text-foreground">{candidate.name}</span>
                        <span className="truncate font-mono text-[11px] text-muted-foreground">
                          {candidateAddress(candidate)}
                        </span>
                      </span>
                    </label>
                  ))}
                </fieldset>
                {error ? <p className="whitespace-pre-line text-[11px] text-destructive" role="alert">{error}</p> : null}
                <div className="flex justify-between gap-2">
                  <Button type="button" variant="ghost" size="sm" disabled={busy} onClick={() => setStep({ kind: 'pick' })}>
                    <ChevronLeft aria-hidden="true" />
                    Back
                  </Button>
                  <Button type="submit" size="sm" disabled={busy || !step.picked.some(Boolean)}>
                    {busy ? <Loader2 className="animate-spin" aria-hidden="true" /> : null}
                    {`Add ${step.picked.filter(Boolean).length} connector${step.picked.filter(Boolean).length === 1 ? '' : 's'}`}
                  </Button>
                </div>
              </form>
            ) : (
              <div className="grid gap-3" data-testid="mcp-add-sign-in">
                {signIn.pendingServerId === step.serverId ? (
                  <div className="flex items-center justify-between gap-3">
                    <span className="flex items-center gap-2 text-xs text-foreground" role="status">
                      <Loader2 className="size-3.5 animate-spin text-muted-foreground" aria-hidden="true" />
                      Finish in your browser
                    </span>
                    <Button type="button" variant="outline" size="sm" onClick={signIn.cancel}>
                      Cancel
                    </Button>
                  </div>
                ) : (
                  <>
                    <FieldError>{signIn.outcome?.serverId === step.serverId ? signIn.outcome.text : null}</FieldError>
                    <div className="flex justify-end gap-2">
                      <Button type="button" variant="ghost" size="sm" onClick={onClose}>
                        Close
                      </Button>
                      <Button type="button" size="sm" onClick={() => void signIn.start(step.serverId, step.name)}>
                        Sign in
                      </Button>
                    </div>
                  </>
                )}
              </div>
            )}
          </div>
        </DialogPrimitive.Content>
      </DialogPrimitive.Portal>
    </DialogPrimitive.Root>
  )
}

function DraftForm({
  draft,
  busy,
  nameError,
  error,
  onChange,
  onBack,
  onSubmit,
}: {
  draft: Draft
  busy: boolean
  nameError: string | null
  error: string | null
  onChange: (draft: Draft) => void
  onBack: () => void
  onSubmit: () => void
}) {
  const set = (fields: Partial<Draft>) => onChange({ ...draft, ...fields })
  const ready = draft.name.trim() !== '' && (draft.kind === 'http' ? draft.url.trim() !== '' : draft.command.trim() !== '')
  return (
    <form
      className="grid gap-3"
      onSubmit={(event) => {
        event.preventDefault()
        if (ready) onSubmit()
      }}
    >
      <fieldset className="grid gap-3" disabled={busy}>
        <div className="grid gap-1">
          <FieldLabel htmlFor="mcp-add-name">Name</FieldLabel>
          <Input
            id="mcp-add-name"
            value={draft.name}
            aria-invalid={nameError ? true : undefined}
            onChange={(event) => set({ name: event.target.value })}
          />
          <FieldError>{nameError}</FieldError>
        </div>
        {draft.kind === 'http' ? (
          <>
            <div className="grid gap-1">
              <FieldLabel htmlFor="mcp-add-url">URL</FieldLabel>
              <Input id="mcp-add-url" value={draft.url} className="font-mono" onChange={(event) => set({ url: event.target.value })} />
            </div>
            <KvRowsEditor label="Headers" kind="header" rows={draft.rows} onChange={(rows) => set({ rows })} />
          </>
        ) : (
          <>
            <div className="grid gap-1">
              <FieldLabel htmlFor="mcp-add-command">Command</FieldLabel>
              <Input
                id="mcp-add-command"
                value={draft.command}
                className="font-mono"
                onChange={(event) => set({ command: event.target.value })}
              />
            </div>
            <div className="grid gap-1">
              <FieldLabel htmlFor="mcp-add-args">Arguments</FieldLabel>
              <Input id="mcp-add-args" value={draft.args} className="font-mono" onChange={(event) => set({ args: event.target.value })} />
            </div>
            <KvRowsEditor label="Environment" kind="env" rows={draft.rows} onChange={(rows) => set({ rows })} />
          </>
        )}
      </fieldset>
      <FieldError>{error}</FieldError>
      <div className="flex justify-between gap-2">
        <Button type="button" variant="ghost" size="sm" disabled={busy} onClick={onBack}>
          <ChevronLeft aria-hidden="true" />
          Back
        </Button>
        <Button type="submit" size="sm" disabled={busy || !ready}>
          {busy ? <Loader2 className="animate-spin" aria-hidden="true" /> : null}
          Add connector
        </Button>
      </div>
    </form>
  )
}
