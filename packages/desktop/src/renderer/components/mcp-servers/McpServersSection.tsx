import { MoreHorizontal, Plug, Plus, RefreshCw } from 'lucide-react'
import { useCallback, useEffect, useMemo, useState, type ReactNode } from 'react'
import { Alert, AlertDescription } from '@/components/ui/alert'
import { Button } from '@/components/ui/button'
import { Card } from '@/components/ui/card'
import { DropdownMenu, DropdownMenuContent, DropdownMenuItem, DropdownMenuTrigger } from '@/components/ui/dropdown-menu'
import { confirmDialog } from '@/lib/confirm-dialog'
import { cn } from '@/lib/utils'
import type { DiscoveredMcpServerRow } from '../../../core/mcp-servers/discovery'
import type { HostMcpServerProblem } from '../../../core/mcp-servers/service'
import type { HostMcpServerView } from '../../../core/mcp-servers/store'
import type { DesktopLocalAgentStatus } from '../../../shared/desktop-api'
import { AddMcpServerDialog } from './AddMcpServerDialog'
import { announceMcpChange } from './change-notices'
import { McpServerPage } from './McpServerPage'
import {
  BLOCKER_TEXT,
  agentName,
  audienceSummary,
  codeText,
  errorText,
  joinNames,
  labelMcpWorkspaces,
  serverAddress,
  serverStatus,
  type McpAgent,
  type McpWorkspace,
} from './mcp-servers-model'
import { StatusText } from './parts'
import { useMcpSignIn, type McpSignIn } from './useMcpSignIn'

const api = () => window.noopDesktop.mcpServers

type ListState = { servers: HostMcpServerView[]; credentialsUnavailable: boolean }

/** Settings › MCP servers: Noop's own servers, the ones found in the agents' configs, and a server's page in place. */
export function McpServersSection({ localAgents }: { localAgents: readonly DesktopLocalAgentStatus[] }) {
  const agents = useMemo<McpAgent[]>(
    () =>
      localAgents
        .filter((agent) => agent.availability === 'detected' && agent.management === 'supported')
        .map((agent) => ({ id: agent.id, name: agent.name })),
    [localAgents]
  )
  const [list, setList] = useState<ListState | null>(null)
  const [listError, setListError] = useState<string | null>(null)
  const [problems, setProblems] = useState<Map<string, HostMcpServerProblem>>(new Map())
  const [checking, setChecking] = useState(false)
  const [discovered, setDiscovered] = useState<DiscoveredMcpServerRow[] | null>(null)
  const [discoveryError, setDiscoveryError] = useState<string | null>(null)
  const [workspaces, setWorkspaces] = useState<McpWorkspace[]>([])
  const [openId, setOpenId] = useState<string | null>(null)
  const [adding, setAdding] = useState(false)
  const signIn = useMcpSignIn()

  const loadList = useCallback(async () => {
    try {
      setList(await api().list())
      setListError(null)
    } catch (error) {
      setListError(errorText(error, "Could not load your connectors."))
    }
  }, [])
  const loadProblems = useCallback(async () => {
    setChecking(true)
    try {
      setProblems(new Map((await api().problems()).map((problem) => [problem.serverId, problem])))
    } catch (error) {
      console.error('[mcp-servers] status check failed', error)
    } finally {
      setChecking(false)
    }
  }, [])
  const loadDiscovery = useCallback(async () => {
    try {
      setDiscovered(await api().discover())
      setDiscoveryError(null)
    } catch (error) {
      setDiscoveryError(errorText(error, "Could not read your agents' own connector settings."))
    }
  }, [])
  const refresh = useCallback(
    () => Promise.all([loadList(), loadProblems(), loadDiscovery()]),
    [loadList, loadProblems, loadDiscovery]
  )

  useEffect(() => {
    void refresh()
    return api().onChanged(() => void refresh())
  }, [refresh])

  useEffect(() => {
    const take = (projects: McpWorkspace[]) =>
      setWorkspaces((current) => (JSON.stringify(current) === JSON.stringify(projects) ? current : projects))
    void window.noopDesktop.workspace.getStatus().then(
      (status) => take(status.projects),
      () => undefined
    )
    return window.noopDesktop.workspace.onStatusChange((status) => take(status.projects))
  }, [])

  const [bots, setBots] = useState<ReadonlyArray<{ botId: string; name: string }>>([])
  useEffect(() => {
    void window.noopDesktop.bots.getSnapshot().then(
      (snapshot) => setBots(snapshot.bots),
      () => undefined
    )
    return window.noopDesktop.bots.onChange((snapshot) => setBots(snapshot.bots))
  }, [])
  const labelledWorkspaces = useMemo(() => labelMcpWorkspaces(workspaces, bots), [workspaces, bots])

  const closeAdd = useCallback(() => setAdding(false), [])
  const openServer = list?.servers.find((server) => server.id === openId) ?? null

  return (
    <Card as="section" data-testid="desktop-mcp-servers" className="min-w-0 gap-0 bg-inset p-5">
      <div className="grid grid-cols-[20px_minmax(0,1fr)_auto] items-start gap-2.5 border-b border-border-subtle pb-3.5">
        <span className="mt-0.5 text-primary">
          <Plug size={17} aria-hidden="true" />
        </span>
        <div className="min-w-0">
          <h2 className="text-[13px] font-semibold text-foreground">Connectors</h2>
          <p className="mt-1 text-[11px] leading-relaxed text-muted-foreground">
            Connect an app or tool once. Every new session on this computer gets it, for the agents and workspaces you choose.
          </p>
        </div>
        <div className="flex items-center gap-2">
          <Button type="button" variant="outline" size="sm" disabled={checking} onClick={() => void refresh()}>
            <RefreshCw size={13} className={cn(checking && 'animate-spin')} aria-hidden="true" />
            Refresh
          </Button>
          <Button type="button" size="sm" onClick={() => setAdding(true)}>
            <Plus size={13} aria-hidden="true" />
            Add a connector
          </Button>
        </div>
      </div>

      {list?.credentialsUnavailable ? (
        <Alert className="mt-3.5">
          <AlertDescription>
            Noop can't unlock saved secrets on this computer, so connectors that need a key or a sign-in won't work until
            secure storage is available.
          </AlertDescription>
        </Alert>
      ) : null}

      {openServer ? (
        <McpServerPage
          key={openServer.id}
          server={openServer}
          problem={problems.get(openServer.id)}
          agents={agents}
          workspaces={labelledWorkspaces}
          signIn={signIn}
          onBack={() => setOpenId(null)}
        />
      ) : listError ? (
        <Alert variant="destructive" className="mt-3.5">
          <AlertDescription className="flex items-center justify-between gap-3">
            {listError}
            <Button type="button" variant="outline" size="xs" onClick={() => void loadList()}>
              Retry
            </Button>
          </AlertDescription>
        </Alert>
      ) : !list ? (
        <p className="pt-3.5 text-xs text-muted-foreground" role="status">
          Loading…
        </p>
      ) : (
        <ServerLists
          servers={list.servers}
          problems={problems}
          discovered={discovered}
          discoveryError={discoveryError}
          agents={agents}
          workspaces={labelledWorkspaces}
          signIn={signIn}
          onOpen={setOpenId}
          onAdd={() => setAdding(true)}
        />
      )}

      <AddMcpServerDialog open={adding} signIn={signIn} onClose={closeAdd} />
    </Card>
  )
}

function ServerLists({
  servers,
  problems,
  discovered,
  discoveryError,
  agents,
  workspaces,
  signIn,
  onOpen,
  onAdd,
}: {
  servers: HostMcpServerView[]
  problems: Map<string, HostMcpServerProblem>
  discovered: DiscoveredMcpServerRow[] | null
  discoveryError: string | null
  agents: readonly McpAgent[]
  workspaces: readonly McpWorkspace[]
  signIn: McpSignIn
  onOpen: (id: string) => void
  onAdd: () => void
}) {
  const agentRows = (discovered ?? []).filter((row) => !row.inNoop)
  const movable = agentRows.filter((row) => row.movable)
  const firstRun = servers.length === 0 && movable.length > 0
  const empty = servers.length === 0 && discovered !== null && agentRows.length === 0

  if (empty && !discoveryError) {
    return (
      <div className="grid justify-items-center gap-2.5 py-8 text-center">
        <p className="text-xs text-muted-foreground">No connectors yet.</p>
        <Button type="button" size="sm" onClick={onAdd}>
          <Plus size={13} aria-hidden="true" />
          Add a connector
        </Button>
      </div>
    )
  }

  const yours =
    servers.length > 0 ? (
      <Group title="Yours">
        {servers.map((server) => (
          <ServerRow
            key={server.id}
            server={server}
            problem={problems.get(server.id)}
            agents={agents}
            workspaces={workspaces}
            signIn={signIn}
            onOpen={() => onOpen(server.id)}
          />
        ))}
      </Group>
    ) : null
  const inAgents = (
    <AgentServers rows={agentRows} movable={movable} firstRun={firstRun} error={discoveryError} agents={agents} />
  )

  return firstRun ? (
    <>
      {inAgents}
      {yours}
    </>
  ) : (
    <>
      {yours}
      {inAgents}
    </>
  )
}

function Group({ title, action, children }: { title: string; action?: ReactNode; children: ReactNode }) {
  return (
    <div className="border-b border-border-subtle py-3 last:border-b-0">
      <div className="flex min-h-7 items-center justify-between gap-2">
        <h3 className="text-xs font-semibold text-foreground">{title}</h3>
        {action}
      </div>
      <div className="mt-1 divide-y divide-border-subtle">{children}</div>
    </div>
  )
}

function ServerRow({
  server,
  problem,
  agents,
  workspaces,
  signIn,
  onOpen,
}: {
  server: HostMcpServerView
  problem: HostMcpServerProblem | undefined
  agents: readonly McpAgent[]
  workspaces: readonly McpWorkspace[]
  signIn: McpSignIn
  onOpen: () => void
}) {
  const status = serverStatus(server, problem)
  const pending = signIn.pendingServerId === server.id
  return (
    <div className="grid grid-cols-[minmax(0,1fr)_auto] items-center gap-3 py-2" data-testid={`mcp-server-${server.name}`}>
      <button
        type="button"
        className="grid min-w-0 cursor-pointer gap-0.5 rounded-md text-left outline-none focus-visible:ring-[3px] focus-visible:ring-ring/40"
        onClick={onOpen}
      >
        <strong className="truncate text-xs font-medium text-foreground">{server.name}</strong>
        <span className="truncate font-mono text-[11px] text-muted-foreground" title={serverAddress(server)}>
          {serverAddress(server)}
        </span>
        <span className="truncate text-[11px] text-muted-foreground">{audienceSummary(server, agents, workspaces)}</span>
      </button>
      {/* Fixed width and height so the row does not move when the status arrives. */}
      <div className="flex h-7 w-44 items-center justify-end gap-2">
        {pending ? (
          <span className="whitespace-nowrap text-[11px] text-muted-foreground" role="status">
            Finish in your browser
          </span>
        ) : (
          <>
            <StatusText status={status} />
            {status.kind === 'needs_sign_in' ? (
              <Button type="button" size="xs" onClick={() => void signIn.start(server.id, server.name)}>
                Sign in
              </Button>
            ) : null}
          </>
        )}
      </div>
    </div>
  )
}

function AgentServers({
  rows,
  movable,
  firstRun,
  error,
  agents,
}: {
  rows: DiscoveredMcpServerRow[]
  movable: DiscoveredMcpServerRow[]
  firstRun: boolean
  error: string | null
  agents: readonly McpAgent[]
}) {
  const [busy, setBusy] = useState<string | null>(null)
  const [rowError, setRowError] = useState<{ key: string; text: string } | null>(null)

  if (rows.length === 0 && !error) return null

  const agentList = (row: DiscoveredMcpServerRow) =>
    joinNames(row.harnesses.filter((id) => id !== 'claude-desktop').map((id) => agentName(id, agents)))

  const run = async (key: string, action: () => Promise<void>) => {
    setBusy(key)
    setRowError(null)
    try {
      await action()
    } catch (caught) {
      setRowError({ key, text: errorText(caught, 'Something went wrong.') })
    } finally {
      setBusy(null)
    }
  }

  const move = async (row: DiscoveredMcpServerRow) => {
    const confirmed = await confirmDialog(
      `Move ${row.name} to Noop? It will be removed from ${agentList(row)}'s own settings, and every agent you allow will get it from Noop.`,
      { title: 'Move to Noop', confirmLabel: 'Move' }
    )
    if (!confirmed) return
    await run(row.key, async () => {
      await api().move(row.key)
      announceMcpChange(`Moved ${row.name} to Noop`)
    })
  }

  const copy = (row: DiscoveredMcpServerRow) =>
    run(row.key, async () => {
      await api().copy(row.key)
      announceMcpChange(`Copied ${row.name} to Noop`)
    })

  const moveAll = async () => {
    const names = joinNames([...new Set(movable.flatMap((row) => row.harnesses.filter((id) => id !== 'claude-desktop')))].map((id) => agentName(id, agents)))
    const confirmed = await confirmDialog(
      `Move ${movable.length} connector${movable.length === 1 ? '' : 's'} to Noop? They will be removed from ${names}'s own settings, and every agent you allow will get them from Noop.`,
      { title: 'Move to Noop', confirmLabel: 'Move all' }
    )
    if (!confirmed) return
    await run('*', async () => {
      const results = await api().moveAll()
      const moved = results.filter((result) => result.ok).length
      if (moved > 0) announceMcpChange(moved === 1 ? 'Moved 1 connector to Noop' : `Moved ${moved} connectors to Noop`)
      const failed = results.filter((result) => !result.ok)
      if (failed.length > 0) {
        const reasons = [...new Set(failed.map((result) => codeText(result.code)).filter(Boolean))]
        throw new Error([`Could not move ${joinNames(failed.map((result) => result.name))}.`, ...reasons].join(' '))
      }
    })
  }

  return (
    <Group
      title="In your agents"
      action={
        firstRun ? (
          <Button type="button" size="sm" disabled={busy !== null} onClick={() => void moveAll()}>
            Move all to Noop
          </Button>
        ) : undefined
      }
    >
      {error ? <p className="py-2 text-[11px] text-destructive">{error}</p> : null}
      {rowError?.key === '*' ? <p className="py-2 text-[11px] text-destructive" role="alert">{rowError.text}</p> : null}
      {rows.map((row) => (
        <div key={row.key} className="py-2" data-testid={`mcp-agent-server-${row.name}`}>
          <div className="grid grid-cols-[minmax(0,1fr)_auto] items-center gap-3">
            <div className="grid min-w-0 gap-0.5">
              <strong className="truncate text-xs font-medium text-foreground">{row.name}</strong>
              <span className="truncate font-mono text-[11px] text-muted-foreground" title={row.transportSummary}>
                {row.transportSummary}
              </span>
              <span className="truncate text-[11px] text-muted-foreground">
                {joinNames(row.harnesses.map((id) => agentName(id, agents)))}
              </span>
            </div>
            <div className="flex items-center gap-1.5">
              {row.movable ? (
                <Button type="button" variant="outline" size="xs" disabled={busy !== null} onClick={() => void move(row)}>
                  {busy === row.key ? 'Moving…' : 'Move to Noop'}
                </Button>
              ) : (
                <span className="max-w-52 text-right text-[11px] text-muted-foreground">
                  {row.blockers.map((blocker) => BLOCKER_TEXT[blocker]).join(' · ')}
                </span>
              )}
              <DropdownMenu modal={false}>
                <DropdownMenuTrigger asChild>
                  <Button type="button" variant="ghost" size="icon-xs" aria-label={`More for ${row.name}`} disabled={busy !== null}>
                    <MoreHorizontal aria-hidden="true" />
                  </Button>
                </DropdownMenuTrigger>
                <DropdownMenuContent align="end">
                  {row.movable ? <DropdownMenuItem onSelect={() => void copy(row)}>Copy to Noop</DropdownMenuItem> : null}
                  {[...new Set(row.sources.map((source) => source.configPath))].map((configPath, _index, paths) => (
                    <DropdownMenuItem
                      key={configPath}
                      title={configPath}
                      onSelect={() => void window.noopDesktop.workspace.revealChatFile(configPath)}
                    >
                      {paths.length === 1 ? 'Reveal in Finder' : `Reveal ${configPath.replace(/^\/(?:Users|home)\/[^/]+/, '~')}`}
                    </DropdownMenuItem>
                  ))}
                </DropdownMenuContent>
              </DropdownMenu>
            </div>
          </div>
          {rowError?.key === row.key ? (
            <p className="mt-1 text-[11px] text-destructive" role="alert">
              {rowError.text}
            </p>
          ) : null}
        </div>
      ))}
    </Group>
  )
}
