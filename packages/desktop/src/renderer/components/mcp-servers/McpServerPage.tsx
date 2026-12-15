import { ChevronLeft, Trash2 } from 'lucide-react'
import { useEffect, useRef, useState, type FocusEvent } from 'react'
import { Button } from '@/components/ui/button'
import { Input } from '@/components/ui/input'
import { Switch } from '@/components/ui/switch'
import { confirmDialog } from '@/lib/confirm-dialog'
import type { HostMcpServerProblem } from '../../../core/mcp-servers/service'
import type { HostMcpServerView } from '../../../core/mcp-servers/store'
import { isHostMcpServerOnForWorkspace, type HostMcpWorkspaces } from '../../../core/mcp-servers/types'
import { announceMcpChange } from './change-notices'
import {
  errorText,
  joinArgs,
  nextWorkspaces,
  serverAddress,
  splitArgs,
  usesSignIn,
  workspaceKey,
  type McpAgent,
  type McpWorkspace,
} from './mcp-servers-model'
import {
  Block,
  FieldError,
  FieldLabel,
  KvRowsEditor,
  envFromRows,
  headersFromRows,
  newKvRow,
  type KvRow,
} from './parts'
import type { McpSignIn } from './useMcpSignIn'

const api = () => window.noopDesktop.mcpServers

export function McpServerPage({
  server,
  problem,
  agents,
  workspaces,
  signIn,
  onBack,
}: {
  server: HostMcpServerView
  problem: HostMcpServerProblem | undefined
  agents: readonly McpAgent[]
  workspaces: readonly McpWorkspace[]
  signIn: McpSignIn
  onBack: () => void
}) {
  const [removing, setRemoving] = useState(false)
  const [removeError, setRemoveError] = useState<string | null>(null)
  const signsIn = usesSignIn(server, problem)

  const remove = async () => {
    const confirmed = await confirmDialog(
      `Remove ${server.name}? Agents stop getting it in new sessions. Saved keys and sign-in for it are deleted.`,
      { title: 'Remove connector', confirmLabel: 'Remove', destructive: true }
    )
    if (!confirmed) return
    setRemoving(true)
    setRemoveError(null)
    try {
      await api().remove(server.id)
      announceMcpChange(`Removed ${server.name}`)
      onBack()
    } catch (error) {
      setRemoveError(errorText(error, 'Could not remove the connector.'))
      setRemoving(false)
    }
  }

  return (
    <div className="grid gap-3 pt-3.5" data-testid="mcp-server-page">
      <div>
        <Button type="button" variant="ghost" size="xs" className="-ml-2" onClick={onBack}>
          <ChevronLeft aria-hidden="true" />
          Connectors
        </Button>
      </div>
      <NameField server={server} />
      <p className="-mt-1.5 truncate font-mono text-[11px] text-muted-foreground" title={serverAddress(server)}>
        {serverAddress(server)}
      </p>

      {signsIn ? <SignInBlock server={server} problem={problem} signIn={signIn} /> : null}
      {server.transport.type === 'stdio' ? (
        <LaunchBlock server={server} />
      ) : !signsIn ? (
        <ConnectionBlock server={server} signIn={signIn} />
      ) : null}
      <AgentsBlock server={server} agents={agents} />
      <WorkspacesBlock server={server} workspaces={workspaces} />
      {server.transport.type === 'stdio' ? <AdvancedBlock server={server} /> : null}

      <div className="flex items-center gap-3">
        <Button type="button" variant="outline" size="sm" disabled={removing} onClick={() => void remove()}>
          <Trash2 aria-hidden="true" />
          {removing ? 'Removing…' : 'Remove'}
        </Button>
        <FieldError>{removeError}</FieldError>
      </div>
    </div>
  )
}

function NameField({ server }: { server: HostMcpServerView }) {
  const [name, setName] = useState(server.name)
  const [saving, setSaving] = useState(false)
  const [error, setError] = useState<string | null>(null)
  useEffect(() => setName(server.name), [server.name])

  const save = async () => {
    const next = name.trim()
    if (next === server.name) return
    setSaving(true)
    setError(null)
    try {
      await api().update(server.id, { name: next })
      announceMcpChange(`Renamed ${server.name} to ${next}`)
    } catch (caught) {
      setError(errorText(caught, 'Could not rename the connector.'))
    } finally {
      setSaving(false)
    }
  }

  return (
    <div className="grid gap-1">
      <Input
        aria-label="Connector name"
        value={name}
        disabled={saving}
        aria-invalid={error ? true : undefined}
        className="h-9 max-w-sm text-sm font-semibold"
        onChange={(event) => setName(event.target.value)}
        onBlur={() => void save()}
        onKeyDown={(event) => {
          if (event.key === 'Enter') event.currentTarget.blur()
        }}
      />
      <FieldError>{error}</FieldError>
    </div>
  )
}

function SignInBlock({
  server,
  problem,
  signIn,
}: {
  server: HostMcpServerView
  problem: HostMcpServerProblem | undefined
  signIn: McpSignIn
}) {
  const [signingOut, setSigningOut] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const pending = signIn.pendingServerId === server.id
  const signedIn = server.signedIn && problem?.status !== 'needs_sign_in'
  const outcome = signIn.outcome?.serverId === server.id ? signIn.outcome.text : null

  const signOut = async () => {
    setSigningOut(true)
    setError(null)
    try {
      await api().signOut(server.id)
      announceMcpChange(`Signed out of ${server.name}`)
    } catch (caught) {
      setError(errorText(caught, 'Could not sign out.'))
    } finally {
      setSigningOut(false)
    }
  }

  return (
    <Block title="Sign-in">
      <div className="flex min-h-7 flex-wrap items-center justify-between gap-3">
        <span className="text-xs text-foreground" role="status">
          {pending ? 'Finish in your browser' : signedIn ? 'Signed in' : 'Needs sign-in'}
        </span>
        <div className="flex items-center gap-2">
          {pending ? (
            <Button type="button" variant="outline" size="sm" onClick={signIn.cancel}>
              Cancel
            </Button>
          ) : signedIn ? (
            <>
              <Button
                type="button"
                variant="outline"
                size="sm"
                disabled={signingOut}
                onClick={() => void signIn.start(server.id, server.name)}
              >
                Sign in again
              </Button>
              <Button type="button" variant="ghost" size="sm" disabled={signingOut} onClick={() => void signOut()}>
                {signingOut ? 'Signing out…' : 'Sign out'}
              </Button>
            </>
          ) : (
            <Button type="button" size="sm" onClick={() => void signIn.start(server.id, server.name)}>
              Sign in
            </Button>
          )}
        </div>
      </div>
      <FieldError>{error ?? outcome}</FieldError>
    </Block>
  )
}

/** Saves when focus leaves the block, if anything changed. */
function useBlurSave(save: () => Promise<void>) {
  const saving = useRef(false)
  return (event: FocusEvent<HTMLElement>) => {
    if (event.currentTarget.contains(event.relatedTarget as Node | null) || saving.current) return
    saving.current = true
    void save().finally(() => {
      saving.current = false
    })
  }
}

function envRows(server: HostMcpServerView): KvRow[] {
  if (server.transport.type !== 'stdio') return []
  const plain = Object.entries(server.transport.env).map(([key, value]) => newKvRow({ key, value }))
  const secret = server.secrets.env.map(({ key, configured }) =>
    newKvRow({ key, secret: true, configured, saved: configured })
  )
  return [...plain, ...secret]
}

function headerRows(server: HostMcpServerView): KvRow[] {
  return server.secrets.headers.map(({ key, configured }) => newKvRow({ key, secret: true, configured, saved: configured }))
}

function LaunchBlock({ server }: { server: HostMcpServerView }) {
  const transport = server.transport.type === 'stdio' ? server.transport : null
  const [command, setCommand] = useState(transport?.command ?? '')
  const [args, setArgs] = useState(joinArgs(transport?.args ?? []))
  const [rows, setRows] = useState<KvRow[]>(() => envRows(server))
  const [dirty, setDirty] = useState(false)
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState<string | null>(null)

  // Take the saved values again after a save or an outside change, unless the user is mid-edit.
  useEffect(() => {
    if (dirty || !transport) return
    setCommand(transport.command)
    setArgs(joinArgs(transport.args))
    setRows(envRows(server))
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [server.updatedAt])

  const edit = <T,>(setter: (value: T) => void) => (value: T) => {
    setter(value)
    setDirty(true)
  }

  const save = async () => {
    if (!dirty) return
    if (!command.trim()) {
      setError('Enter a command.')
      return
    }
    setBusy(true)
    setError(null)
    try {
      await api().update(server.id, {
        transport: { type: 'stdio', command: command.trim(), args: splitArgs(args), ...envFromRows(rows) },
      })
      setDirty(false)
      announceMcpChange(`Saved ${server.name}`)
    } catch (caught) {
      setError(errorText(caught, 'Could not save.'))
    } finally {
      setBusy(false)
    }
  }
  const onBlur = useBlurSave(save)

  return (
    <div onBlur={onBlur}>
      <Block title="Launch">
        <div className="grid gap-1">
          <FieldLabel htmlFor={`mcp-command-${server.id}`}>Command</FieldLabel>
          <Input
            id={`mcp-command-${server.id}`}
            value={command}
            className="font-mono"
            onChange={(event) => edit(setCommand)(event.target.value)}
          />
        </div>
        <div className="grid gap-1">
          <FieldLabel htmlFor={`mcp-args-${server.id}`}>Arguments</FieldLabel>
          <Input
            id={`mcp-args-${server.id}`}
            value={args}
            className="font-mono"
            onChange={(event) => edit(setArgs)(event.target.value)}
          />
        </div>
        <KvRowsEditor label="Environment" kind="env" rows={rows} onChange={edit(setRows)} />
        <SaveLine busy={busy} error={error} />
      </Block>
    </div>
  )
}

function ConnectionBlock({ server, signIn }: { server: HostMcpServerView; signIn: McpSignIn }) {
  const transport = server.transport.type === 'http' ? server.transport : null
  const [url, setUrl] = useState(transport?.url ?? '')
  const [rows, setRows] = useState<KvRow[]>(() => headerRows(server))
  const [dirty, setDirty] = useState(false)
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState<string | null>(null)

  useEffect(() => {
    if (dirty || !transport) return
    setUrl(transport.url)
    setRows(headerRows(server))
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [server.updatedAt])

  const save = async () => {
    if (!dirty) return
    if (!url.trim()) {
      setError('Enter a URL.')
      return
    }
    setBusy(true)
    setError(null)
    try {
      const result = await api().update(server.id, {
        transport: { type: 'http', url: url.trim(), headers: headersFromRows(rows) },
      })
      setDirty(false)
      announceMcpChange(`Saved ${server.name}`)
      if (result.needsSignIn) await signIn.start(server.id, result.server.name)
    } catch (caught) {
      setError(errorText(caught, 'Could not save.'))
    } finally {
      setBusy(false)
    }
  }
  const onBlur = useBlurSave(save)

  return (
    <div onBlur={onBlur}>
      <Block title="Connection">
        <div className="grid gap-1">
          <FieldLabel htmlFor={`mcp-url-${server.id}`}>URL</FieldLabel>
          <Input
            id={`mcp-url-${server.id}`}
            value={url}
            className="font-mono"
            onChange={(event) => {
              setUrl(event.target.value)
              setDirty(true)
            }}
          />
        </div>
        <KvRowsEditor
          label="Headers"
          kind="header"
          rows={rows}
          onChange={(next) => {
            setRows(next)
            setDirty(true)
          }}
        />
        <SaveLine busy={busy} error={error} />
      </Block>
    </div>
  )
}

/** Reserves one line under an edit block for "Saving…" or the error, so nothing below moves. */
function SaveLine({ busy, error }: { busy: boolean; error: string | null }) {
  return (
    <p className={error ? 'min-h-4 text-[11px] text-destructive' : 'min-h-4 text-[11px] text-muted-foreground'} role={error ? 'alert' : 'status'}>
      {error ?? (busy ? 'Saving…' : '')}
    </p>
  )
}

function AgentsBlock({ server, agents }: { server: HostMcpServerView; agents: readonly McpAgent[] }) {
  const [busy, setBusy] = useState<string | null>(null)
  const [error, setError] = useState<string | null>(null)

  const toggle = async (agent: McpAgent, enabled: boolean) => {
    setBusy(agent.id)
    setError(null)
    try {
      await api().setAgentEnabled(server.id, agent.id, enabled)
      announceMcpChange(`${agent.name} turned ${enabled ? 'on' : 'off'} for ${server.name}`)
    } catch (caught) {
      setError(errorText(caught, 'Could not change the agent.'))
    } finally {
      setBusy(null)
    }
  }

  return (
    <Block title="Agents">
      {agents.length === 0 ? (
        <p className="text-[11px] text-muted-foreground">No agents are installed on this computer yet.</p>
      ) : (
        <div className="grid gap-2">
          {agents.map((agent) => {
            const on = !server.agentsOff.includes(agent.id)
            return (
              <label key={agent.id} className="flex items-center justify-between gap-3 text-xs text-foreground">
                {agent.name}
                <Switch
                  checked={on}
                  disabled={busy !== null}
                  aria-label={agent.name}
                  onCheckedChange={(checked) => void toggle(agent, checked)}
                />
              </label>
            )
          })}
        </div>
      )}
      <FieldError>{error}</FieldError>
    </Block>
  )
}

function WorkspacesBlock({ server, workspaces }: { server: HostMcpServerView; workspaces: readonly McpWorkspace[] }) {
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState<string | null>(null)

  const apply = async (next: HostMcpWorkspaces) => {
    setBusy(true)
    setError(null)
    try {
      await api().setWorkspaces(server.id, next)
      announceMcpChange(`Workspaces changed for ${server.name}`)
    } catch (caught) {
      setError(errorText(caught, 'Could not change the workspaces.'))
    } finally {
      setBusy(false)
    }
  }

  return (
    <Block title="Workspaces">
      <fieldset className="grid gap-2" disabled={busy}>
        <legend className="sr-only">Workspaces that get {server.name}</legend>
        {workspaces.map((workspace) => {
          const key = workspaceKey(workspace)
          const checked = isHostMcpServerOnForWorkspace(server, key)
          return (
            <label key={key} className="flex min-w-0 items-center gap-2 text-xs text-foreground" title={workspace.root}>
              <input
                type="checkbox"
                className="size-3.5 shrink-0 accent-primary"
                checked={checked}
                onChange={(event) => void apply(nextWorkspaces(server, workspaces, { key, on: event.target.checked }))}
              />
              <span className="truncate">{workspace.displayName}</span>
            </label>
          )
        })}
        <label className="flex items-center gap-2 text-xs text-foreground">
          <input
            type="checkbox"
            className="size-3.5 shrink-0 accent-primary"
            checked={server.workspaces.later}
            onChange={(event) => void apply(nextWorkspaces(server, workspaces, { later: event.target.checked }))}
          />
          Workspaces added later
        </label>
      </fieldset>
      <FieldError>{error}</FieldError>
    </Block>
  )
}

function AdvancedBlock({ server }: { server: HostMcpServerView }) {
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState<string | null>(null)

  const toggle = async (on: boolean) => {
    setBusy(true)
    setError(null)
    try {
      await api().setSharedProcess(server.id, on)
      announceMcpChange(on ? `${server.name} now shares one process across agents` : `${server.name} now runs one copy per agent`)
    } catch (caught) {
      setError(errorText(caught, 'Could not change the setting.'))
    } finally {
      setBusy(false)
    }
  }

  return (
    <Block title="Advanced">
      <div className="flex items-start justify-between gap-4">
        <div className="grid gap-1">
          <span className="text-xs font-medium text-foreground" id={`mcp-shared-${server.id}`}>
            Share one process across agents
          </span>
          <span className="text-[11px] text-muted-foreground">
            Noop runs the command once and every agent connects to it, instead of each agent starting its own copy. The shared copy runs outside your workspaces and keeps one state for all agents, so leave this off for connectors that work on the current folder.
          </span>
        </div>
        <Switch
          checked={server.sharedProcess}
          disabled={busy}
          aria-labelledby={`mcp-shared-${server.id}`}
          onCheckedChange={(checked) => void toggle(checked)}
        />
      </div>
      <FieldError>{error}</FieldError>
    </Block>
  )
}
