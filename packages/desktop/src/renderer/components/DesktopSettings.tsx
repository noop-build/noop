import {
  Bot,
  CheckCircle2,
  ChevronDown,
  Copy,
  ExternalLink,
  Github,
  KeyRound,
  Link2,
  LogOut,
  MoreHorizontal,
  Plus,
  RefreshCw,
  Server,
  Settings,
  ShieldCheck,
  Smartphone,
  Sparkles,
  Terminal,
  Trash2,
  UserRound,
  Users,
  Info,
  Plug,
  Vault as VaultIcon,
  X,
} from 'lucide-react'
import { Fragment, useEffect, useState, type CSSProperties, type ReactNode } from 'react'
import { useHarnessModelCatalog } from '../hooks/useHarnessModelCatalog'
import type { ClaudeUsage } from '../../core/claude-usage'
import { Alert, AlertDescription } from '@/components/ui/alert'
import { Avatar, AvatarFallback } from '@/components/ui/avatar'
import { Badge } from '@/components/ui/badge'
import { Button } from '@/components/ui/button'
import { Card } from '@/components/ui/card'
import {
  Collapsible,
  CollapsibleContent,
  CollapsibleTrigger,
} from '@/components/ui/collapsible'
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuTrigger,
} from '@/components/ui/dropdown-menu'
import {
  HoverCard,
  HoverCardContent,
  HoverCardTrigger,
} from '@/components/ui/hover-card'
import { Input } from '@/components/ui/input'
import { Label } from '@/components/ui/label'
import { Progress } from '@/components/ui/progress'
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from '@/components/ui/select'
import { ToggleGroup, ToggleGroupItem } from '@/components/ui/toggle-group'
import {
  getHarnessModelChoices,
  type ComposerFollowUpBehavior,
} from '@noop-build/unified-chat-ui'
import { cn } from '@/lib/utils'
import type {
  DesktopAgentInventory,
  DesktopAppearanceStatus,
  DesktopAuthStatus,
  DesktopApprovalRule,
  DesktopClaudeAuthStatus,
  DesktopCopilotAuthStatus,
  DesktopCopilotProviderType,
  DesktopCodexAuthStatus,
  DesktopDriverPreferenceStatus,
  DesktopHarnessOverrideId,
  DesktopHarnessOverrides,
  DesktopHarnessUnifierSnapshot,
  DesktopLocalAgentSnapshot,
  DesktopOpenCodeAccessStatus,
  DesktopUpdateStatus,
} from '../../shared/desktop-api'
import {
  isDesktopThemeId,
  type DesktopLocalAgentId,
  type DesktopThemeId,
} from '../../shared/local-agents'
import { ipcErrorMessage } from '@noop-build/unified-chat-ui'
import {
  codexAccountBadge,
  codexProfileKindLabel,
  topCodexModelName,
} from '../../shared/codex-profile-copy'
import type { DesktopSection } from './ActivityRail'
import { LocalAgentRow, LocalAgentSwitch } from './LocalAgentRow'
import { AI_MEMORY_NOTICE } from './ai-memory-notice'
import { useMobileCompanion } from '../hooks/useMobileCompanion'
import { McpServersSection } from './mcp-servers/McpServersSection'
import { VaultSection } from './VaultSection'

export type SettingsCategory =
  | 'general'
  | 'account'
  | 'agents'
  | 'connectors'
  | 'memory'
  | 'permissions'
  | 'vault'
  | 'mobile'

const SETTINGS_CATEGORIES: {
  id: SettingsCategory
  title: string
  description?: string
  icon: typeof Settings
}[] = [
  { id: 'general', title: 'General', icon: Settings },
  {
    id: 'account',
    title: 'Account',
    description: 'Sign in to use Noop. Local agent work stays available without an account.',
    icon: UserRound,
  },
  { id: 'agents', title: 'Agents', icon: Bot },
  { id: 'connectors', title: 'Connectors', icon: Plug },
  { id: 'memory', title: 'Bots & memory', icon: Users },
  { id: 'permissions', title: 'Permissions', icon: ShieldCheck },
  { id: 'vault', title: 'Vault', icon: VaultIcon },
  { id: 'mobile', title: 'Mobile', icon: Smartphone },
]

export function DesktopSettings({
  section,
  initialCategory,
  auth,
  agents,
  appearance,
  localAgents,
  unifier,
  codexAuth,
  claudeAuth,
  copilotAuth,
  driverPreference,
  driverSelectionBusy,
  openCodeAccess,
  appVersion,
  loginEnabled,
  update,
  onCodexAuthChanged,
  onClaudeAuthChanged,
  onCopilotAuthChanged,
  onDriverChanged,
  onThemeChanged,
  followUpBehavior,
  onFollowUpBehaviorChanged,
  harnessOverrides,
  onDefaultModelChanged,
  onManagedAgentsChanged,
  onRefreshLocalAgents,
  onSyncHarnessUnifier,
  onOpenAboutYou,
  onBack,
}: {
  section: Exclude<DesktopSection, 'agent' | 'bots' | 'archived' | 'group' | 'schedules'>
  /** The category to open first (the product tour opens on Agents). */
  initialCategory?: SettingsCategory
  auth: DesktopAuthStatus
  agents: DesktopAgentInventory
  appearance: DesktopAppearanceStatus
  localAgents: DesktopLocalAgentSnapshot
  unifier?: DesktopHarnessUnifierSnapshot
  codexAuth: DesktopCodexAuthStatus
  claudeAuth: DesktopClaudeAuthStatus
  copilotAuth: DesktopCopilotAuthStatus
  driverPreference: DesktopDriverPreferenceStatus
  driverSelectionBusy: boolean
  openCodeAccess: DesktopOpenCodeAccessStatus
  appVersion: string
  loginEnabled: boolean
  update: DesktopUpdateStatus
  onCodexAuthChanged: () => Promise<void>
  onClaudeAuthChanged: () => Promise<void>
  onCopilotAuthChanged: () => Promise<void>
  onDriverChanged: (
    driverId: DesktopDriverPreferenceStatus['driverId']
  ) => Promise<void>
  onThemeChanged: (theme: DesktopThemeId) => void
  /** What Enter does while an agent is working; Cmd/Ctrl+Enter does the other. */
  followUpBehavior: ComposerFollowUpBehavior
  onFollowUpBehaviorChanged: (behavior: ComposerFollowUpBehavior) => void
  harnessOverrides: DesktopHarnessOverrides
  /** After a default model is saved: lets the composer drop its remembered pick for that harness. */
  onDefaultModelChanged: (harness: DesktopHarnessOverrideId) => void
  onManagedAgentsChanged: (agentIds: DesktopLocalAgentId[]) => void
  onRefreshLocalAgents: () => Promise<unknown>
  onSyncHarnessUnifier?: () => Promise<unknown>
  /** Opens the Bots page's shared "About you" memory (USER.md). */
  onOpenAboutYou?: () => void
  onBack: () => void
}) {
  const [category, setCategory] = useState<SettingsCategory>(
    initialCategory ?? (section === 'account' ? 'account' : 'general')
  )
  if (section === 'account' || section === 'settings') {
    const panels: Record<SettingsCategory, ReactNode> = {
      general: <>
        <SettingsSection
          testId="desktop-appearance"
          title="Appearance"
          description="Light, warm, dark, and dim themes apply across the desktop shell."
          action={
            <ToggleGroup
              type="single"
              size="sm"
              value={appearance.theme}
              aria-label="Theme"
              onValueChange={(val) => {
                if (isDesktopThemeId(val)) {
                  onThemeChanged(val)
                }
              }}
            >
              <ToggleGroupItem
                value="dark"
                data-active={appearance.theme === 'dark'}
              >
                Dark
              </ToggleGroupItem>
              <ToggleGroupItem
                value="dim"
                data-active={appearance.theme === 'dim'}
              >
                Dim
              </ToggleGroupItem>
              <ToggleGroupItem
                value="light"
                data-active={appearance.theme === 'light'}
              >
                Light
              </ToggleGroupItem>
              <ToggleGroupItem
                value="warm"
                data-active={appearance.theme === 'warm'}
              >
                Warm
              </ToggleGroupItem>
            </ToggleGroup>
          }
        >
          <NativeUiSettingRow enabled={appearance.nativeUi} />
        </SettingsSection>
        <SettingsSection
          testId="desktop-follow-up-behavior"
          title="Messages while an agent works"
          description="Choose what Enter does when you send a message during a running turn. Cmd/Ctrl+Enter does the other."
        >
          <SettingRow>
            <div className="grid gap-1">
              <strong className="text-xs font-medium text-foreground">
                {followUpBehavior === 'steer' ? 'Steer' : 'Queue'}
              </strong>
              <span className="text-[11px] text-muted-foreground">
                {followUpBehavior === 'steer'
                  ? 'The agent reads your message at its next step and changes course. Codex, Claude, and Pi only; other agents queue.'
                  : 'Your message waits and runs as the next turn once the agent finishes.'}
              </span>
            </div>
            <ToggleGroup
              type="single"
              size="sm"
              value={followUpBehavior}
              aria-label="Messages while an agent works"
              onValueChange={(val) => {
                if (val === 'queue' || val === 'steer') {
                  onFollowUpBehaviorChanged(val)
                }
              }}
            >
              <ToggleGroupItem
                value="queue"
                data-active={followUpBehavior === 'queue'}
              >
                Queue
              </ToggleGroupItem>
              <ToggleGroupItem
                value="steer"
                data-active={followUpBehavior === 'steer'}
              >
                Steer
              </ToggleGroupItem>
            </ToggleGroup>
          </SettingRow>
        </SettingsSection>
        <SettingsSection
          title="Updates"
          description="Noop installs updates only after the local runtime drains."
        >
          <SettingRow>
            <div className="grid gap-1">
              <strong className="text-xs font-medium text-foreground">
                {updateTitle(update)}
              </strong>
              <span
                className="text-[11px] text-muted-foreground"
                data-testid="desktop-current-version"
              >
                Current version {appVersion}
              </span>
            </div>
            <Button
              type="button"
              variant="outline"
              onClick={() => void window.noopDesktop.updates.check()}
            >
              Check for updates
            </Button>
          </SettingRow>
        </SettingsSection>
      </>,
      account: <AccountPanel auth={auth} loginEnabled={loginEnabled} />,
      agents: <>
        <SettingsSection
          testId="desktop-agent-inventory"
          title="Agent runtime"
          description="Select one default coordinator driver; all detected agents remain co-hosted."
        >
          <div className="flex flex-wrap items-start justify-between gap-5 pt-3.5">
            <div className="grid gap-1">
              <strong className="text-xs font-medium text-foreground">
                {agents.coordinator
                  ? `${sourceLabel(agents.coordinator.source)} ${driverLabel(agents.coordinator.driverId)}`
                  : 'Agent runtime unavailable'}
              </strong>
              <span
                className="text-[11px] text-muted-foreground"
                data-testid="desktop-root-codex-source"
              >
                {agents.coordinator
                  ? (agents.coordinator.version ??
                    sourceDetailLabel(agents.coordinator.source))
                  : 'Install the Codex, Claude Code, or OpenCode CLI.'}
              </span>
            </div>
            <DriverPreferenceSelect
              preference={driverPreference}
              busy={driverSelectionBusy}
              onChange={onDriverChanged}
            />
          </div>
        </SettingsSection>
        <DefaultModelsPanel
          overrides={harnessOverrides}
          codexAuth={codexAuth}
          claudeAuth={claudeAuth}
          localAgents={localAgents}
          onChanged={onDefaultModelChanged}
        />
        <LocalAgentsPanel
          snapshot={localAgents}
          onManagedAgentsChanged={onManagedAgentsChanged}
          onRefresh={onRefreshLocalAgents}
        />
        <AgentAccountsPanel
          localAgents={localAgents}
          codexAuth={codexAuth}
          claudeAuth={claudeAuth}
          copilotAuth={copilotAuth}
          openCodeAccess={openCodeAccess}
          onCodexAuthChanged={onCodexAuthChanged}
          onClaudeAuthChanged={onClaudeAuthChanged}
          onCopilotAuthChanged={onCopilotAuthChanged}
        />
      </>,
      connectors: <>
        <McpServersSection localAgents={localAgents.agents} />
        {unifier ? (
          <UnifiedHarnessSkillsPanel
            unifier={unifier}
            onSync={onSyncHarnessUnifier}
          />
        ) : null}
      </>,
      memory: <>
          <SettingsSection
            title="Bots & memory"
            description="What every bot knows about you, and each bot's own notes."
          >
            <AiMemorySettingRow enabled={appearance.memoryEnabled} warning={appearance.memoryWarning} />
            <WorkerWorktreesSettingRow enabled={appearance.workerWorktrees} />
            <SettingRow>
              <div className="grid gap-1">
                <strong className="text-xs font-medium text-foreground">About you</strong>
                <span className="text-[11px] text-muted-foreground">
                  Shared memory (USER.md) that every bot reads. Edit or undo anything.
                </span>
              </div>
              <Button type="button" variant="outline" size="sm" onClick={onOpenAboutYou}>
                <UserRound size={14} aria-hidden="true" />
                Open
              </Button>
            </SettingRow>
          </SettingsSection>
      </>,
      permissions: <>
        <ApprovalRulesPanel />
        <SettingsSection
          title="Runtime isolation"
          description="Private loopback transport and renderer sandbox are active."
        >
          <SettingRow>
            <div className="grid gap-1">
              <strong className="text-xs font-medium text-foreground">
                Local-only by default
              </strong>
              <span className="text-[11px] text-muted-foreground">
                Agent Protocol v1 · Runtime Protocol v1
              </span>
            </div>
            <CheckCircle2
              className="size-[18px] shrink-0 text-success"
              aria-label="Healthy"
            />
          </SettingRow>
        </SettingsSection>
      </>,
      vault: <VaultSection key={auth.user?.id ?? 'local'} />,
      mobile: <MobileCompanionPanel />,
    }
    const shown = SETTINGS_CATEGORIES.filter(entry => entry.id !== 'memory' || onOpenAboutYou)
    const current = shown.find(entry => entry.id === category) ?? shown[0]
    return (
      <SettingsLayout
        title={current.title}
        description={current.description}
        onBack={onBack}
        nav={
          <nav aria-label="Settings" className="flex shrink-0 gap-1 overflow-x-auto border-b px-3 py-2 [scrollbar-width:none] @min-[640px]:w-[200px] @min-[640px]:flex-col @min-[640px]:overflow-visible @min-[640px]:border-r @min-[640px]:border-b-0 @min-[640px]:px-3 @min-[640px]:py-6">
            {shown.map(({ id, title, icon: Icon }) => (
              <button
                key={id}
                type="button"
                aria-current={id === current.id ? 'page' : undefined}
                onClick={() => setCategory(id)}
                className={cn(
                  'flex h-9 shrink-0 items-center gap-2.5 rounded-xl px-3 text-[13px] whitespace-nowrap transition-colors outline-none focus-visible:ring-2 focus-visible:ring-ring',
                  id === current.id ? 'bg-accent text-foreground' : 'text-ink-secondary hover:bg-accent/60 hover:text-foreground'
                )}
              >
                <Icon size={16} aria-hidden="true" />
                {title}
              </button>
            ))}
          </nav>
        }
      >
        {panels[current.id]}
      </SettingsLayout>
    )
  }

  const content = {
    orchestration: {
      title: 'Multi-agent orchestration',
      description: 'Bots recruit other bots into a team and work together in a group chat.',
      heading: 'Bot teams ready',
      copy: 'Ask a bot to recruit others, or add bots from a chat. The team appears under Groups in the sidebar.',
    },
    preview: {
      title: 'Preview',
      description: 'Run and inspect the current local project.',
      heading: 'No preview running',
      copy: 'Attach a project with a supported development command to start a preview.',
    },
    source: {
      title: 'Source control',
      description: 'Review file activity created by local agent turns.',
      heading: 'Working tree ready',
      copy: 'File changes from the selected thread appear in the Review pane.',
    },
    search: {
      title: 'Search',
      description: 'Find threads, files, and actions.',
      heading: 'Search local work',
      copy: 'Use the command palette to search without leaving the keyboard.',
    },
  }[section]

  return (
    <SettingsLayout
      title={content.title}
      description={content.description}
      onBack={onBack}
    >
      <Card className="min-h-[160px] justify-center gap-1.5 bg-inset p-6">
        <h2 className="text-sm font-semibold text-foreground">
          {content.heading}
        </h2>
        <p className="text-xs leading-relaxed text-muted-foreground">
          {content.copy}
        </p>
      </Card>
    </SettingsLayout>
  )
}

function SettingsSection({
  title,
  description,
  action,
  testId,
  tourId,
  dataState,
  dataBusy,
  children,
}: {
  title: string
  description: string
  action?: ReactNode
  testId?: string
  /** The product tour's anchor (`data-tour`). */
  tourId?: string
  dataState?: string
  dataBusy?: boolean
  children: ReactNode
}) {
  return (
    <section
      data-testid={testId}
      data-tour={tourId}
      data-state={dataState}
      data-busy={dataBusy}
      className="flex min-w-0 flex-col rounded-2xl border bg-card p-5 text-card-foreground"
    >
      <div
        className={cn(
          'grid items-start gap-3 border-b border-border-subtle pb-4',
          action ? 'grid-cols-[minmax(0,1fr)_auto]' : 'grid-cols-1'
        )}
      >
        <div className="min-w-0">
          <h2 className="text-sm font-medium text-foreground">{title}</h2>
          <p className="mt-1 text-xs leading-relaxed text-muted-foreground">
            {description}
          </p>
        </div>
        {action}
      </div>
      {children}
    </section>
  )
}

/** The ai-memory switch: starts or stops Noop's ai-memory server (main process). */
function AiMemorySettingRow({ enabled, warning }: { enabled: boolean; warning: string | null }) {
  /** The direction of the switch call in flight, or null. */
  const [busy, setBusy] = useState<'on' | 'off' | null>(null)
  const [error, setError] = useState<string | null>(null)
  const toggle = async () => {
    setBusy(enabled ? 'off' : 'on')
    setError(null)
    try {
      await window.noopDesktop.appearance.setMemoryEnabled(!enabled)
    } catch (caught) {
      setError(ipcErrorMessage(caught, 'Could not change memory.'))
    } finally {
      setBusy(null)
    }
  }
  return (
    <SettingRow testId="desktop-settings-ai-memory">
      <div className="grid gap-1">
        <strong className="text-xs font-medium text-foreground">Memory</strong>
        <span className="text-[11px] text-muted-foreground">{AI_MEMORY_NOTICE}</span>
        {enabled && warning ? <span className="text-[11px] text-warning">{warning}</span> : null}
        {error ? <span className="text-[11px] text-destructive">{error}</span> : null}
      </div>
      <div className="flex items-center gap-2">
        {busy ? (
          <span className="shrink-0 whitespace-nowrap text-[11px] text-muted-foreground" role="status">
            {busy === 'on' ? 'Turning memory on…' : 'Turning memory off…'}
          </span>
        ) : null}
        <LocalAgentSwitch
          checked={enabled}
          disabled={busy !== null}
          label="Memory"
          onChange={() => void toggle()}
        />
      </div>
    </SettingRow>
  )
}

/** Whether a member recruited with `noop-orch recruit --repo` gets its own git worktree; read at each recruit. */
function WorkerWorktreesSettingRow({ enabled }: { enabled: boolean }) {
  const [error, setError] = useState<string | null>(null)
  const toggle = async () => {
    setError(null)
    try {
      await window.noopDesktop.appearance.setWorkerWorktrees(!enabled)
    } catch (caught) {
      setError(ipcErrorMessage(caught, 'Could not change the worktree setting.'))
    }
  }
  return (
    <SettingRow testId="desktop-settings-worker-worktrees">
      <div className="grid gap-1">
        <strong className="text-xs font-medium text-foreground">Worktrees for repository work</strong>
        <span className="text-[11px] text-muted-foreground">
          When a bot works in a git repository, give it its own worktree on a new branch so your checkout stays untouched. Off: it works in the repository folder itself.
        </span>
        {error ? <span className="text-[11px] text-destructive">{error}</span> : null}
      </div>
      <LocalAgentSwitch checked={enabled} label="Worktrees for repository work" onChange={() => void toggle()} />
    </SettingRow>
  )
}

/** Experimental: opens the native (Rust/GPUI) client and hides this window. */
function NativeUiSettingRow({ enabled }: { enabled: boolean }) {
  const [error, setError] = useState<string | null>(null)
  const toggle = async () => {
    setError(null)
    try {
      await window.noopDesktop.appearance.setNativeUi(!enabled)
    } catch (caught) {
      setError(ipcErrorMessage(caught, 'Could not change the native UI setting.'))
    }
  }
  return (
    <SettingRow testId="desktop-settings-native-ui">
      <div className="grid gap-1">
        <strong className="text-xs font-medium text-foreground">Native UI (experimental)</strong>
        <span className="text-[11px] text-muted-foreground">
          Opens the Rust/GPUI client on the same data in place of this window. It is incomplete and some features are missing.
        </span>
        {error ? <span className="text-[11px] text-destructive">{error}</span> : null}
      </div>
      <LocalAgentSwitch checked={enabled} label="Native UI (experimental)" onChange={() => void toggle()} />
    </SettingRow>
  )
}

const NATIVE_CONFIG = '__native__'

/** The efforts each harness takes as a launch default (mirrors `HARNESS_EFFORTS` in core/harness-overrides). */
const HARNESS_EFFORT_OPTIONS: Record<'codex' | 'claude', Array<{ value: string; label: string }>> = {
  codex: [
    { value: 'none', label: 'None' },
    { value: 'minimal', label: 'Minimal' },
    { value: 'low', label: 'Low' },
    { value: 'medium', label: 'Medium' },
    { value: 'high', label: 'High' },
    { value: 'xhigh', label: 'Extra high' },
  ],
  claude: [
    { value: 'low', label: 'Low' },
    { value: 'medium', label: 'Medium' },
    { value: 'high', label: 'High' },
    { value: 'xhigh', label: 'Extra high' },
    { value: 'max', label: 'Max' },
  ],
}

/**
 * Noop's default model (and, for Codex and Claude Code, effort) per harness
 * (`<NOOP_HOME>/config/harness-overrides.json`). "Use my … config" clears it,
 * so the harness's own config decides.
 */
function DefaultModelsPanel({
  overrides,
  codexAuth,
  claudeAuth,
  localAgents,
  onChanged,
}: {
  overrides: DesktopHarnessOverrides
  codexAuth: DesktopCodexAuthStatus
  claudeAuth: DesktopClaudeAuthStatus
  localAgents: DesktopLocalAgentSnapshot
  onChanged: (harness: DesktopHarnessOverrideId) => void
}) {
  const [busy, setBusy] = useState<DesktopHarnessOverrideId | null>(null)
  const [error, setError] = useState<string | null>(null)
  const catalog = useHarnessModelCatalog()
  // The levels the overlay model reports, else every level the harness takes.
  const effortOptions = (harness: 'codex' | 'claude') => {
    const all = HARNESS_EFFORT_OPTIONS[harness]
    const model = overrides[harness]?.model
    const supported = model
      ? catalog
          ?.filter((entry) => entry.harness === harness)
          .flatMap((entry) => entry.models)
          .find((row) => row.model === model)?.capabilities.reasoningEfforts
      : undefined
    const narrowed = supported?.length ? all.filter((option) => supported.includes(option.value)) : []
    return narrowed.length > 0 ? narrowed : all
  }
  const codexAccount =
    codexAuth.accounts.find((account) => account.isDefault) ?? codexAuth.accounts[0]
  const codexModels = codexAccount?.models ?? []
  const claudeAccount =
    claudeAuth.accounts.find((account) => account.isDefault) ?? claudeAuth.accounts[0]
  const rows: Array<{ harness: DesktopHarnessOverrideId; label: string; options: Array<{ value: string; label: string }> }> = [
    {
      harness: 'codex',
      label: 'Codex',
      options: getHarnessModelChoices('codex', { codexModels }).map((choice) => ({
        value: codexModels.find((model) => model.id === choice.id)?.model ?? choice.id,
        label: choice.displayName,
      })),
    },
    {
      harness: 'claude',
      label: 'Claude Code',
      options: getHarnessModelChoices('claude', { claudeModels: claudeAccount?.models ?? [] })
        .filter((choice) => choice.id !== 'default')
        .map((choice) => ({ value: choice.id, label: choice.displayName })),
    },
    {
      harness: 'opencode',
      label: 'OpenCode',
      options: (localAgents.agents.find((agent) => agent.id === 'opencode')?.models ?? [])
        .filter((model) => model.id)
        .map((model) => ({ value: model.id, label: model.displayName })),
    },
  ]
  const choose = async (harness: DesktopHarnessOverrideId, value: string) => {
    setBusy(harness)
    setError(null)
    try {
      await window.noopDesktop.harnessOverrides.setDefaultModel(harness, value === NATIVE_CONFIG ? null : value)
      onChanged(harness)
    } catch (caught) {
      setError(ipcErrorMessage(caught, 'Could not save the default model.'))
    } finally {
      setBusy(null)
    }
  }
  const chooseEffort = async (harness: 'codex' | 'claude', value: string) => {
    setBusy(harness)
    setError(null)
    try {
      await window.noopDesktop.harnessOverrides.setDefaultEffort(harness, value === NATIVE_CONFIG ? null : value)
    } catch (caught) {
      setError(ipcErrorMessage(caught, 'Could not save the default effort.'))
    } finally {
      setBusy(null)
    }
  }
  return (
    <SettingsSection
      testId="desktop-default-models"
      title="Default models"
      description="Used when you don't pick a model or effort in a chat. Noop keeps these on its own side and never changes your Codex, Claude Code, or OpenCode config."
    >
      {rows.map(({ harness, label, options }) => {
        const current = overrides[harness]?.model
        const currentEffort = overrides[harness]?.effort
        const efforts = harness === 'opencode' ? null : effortOptions(harness)
        return (
          <Fragment key={harness}>
            <SettingRow testId={`desktop-default-model-${harness}`}>
              <Label htmlFor={`desktop-default-model-${harness}-select`} className="text-xs">
                {label}
              </Label>
              <Select
                value={current ?? NATIVE_CONFIG}
                disabled={busy !== null}
                onValueChange={(value) => void choose(harness, value)}
              >
                <SelectTrigger id={`desktop-default-model-${harness}-select`} className="w-56">
                  <SelectValue />
                </SelectTrigger>
                <SelectContent>
                  <SelectItem value={NATIVE_CONFIG}>{`Use my ${label} config`}</SelectItem>
                  {current && !options.some((option) => option.value === current) ? (
                    <SelectItem value={current}>{current}</SelectItem>
                  ) : null}
                  {options.map((option) => (
                    <SelectItem key={option.value} value={option.value}>
                      {option.label}
                    </SelectItem>
                  ))}
                </SelectContent>
              </Select>
            </SettingRow>
            {harness !== 'opencode' && efforts ? (
              <SettingRow testId={`desktop-default-effort-${harness}`}>
                <Label htmlFor={`desktop-default-effort-${harness}-select`} className="text-xs">
                  {`${label} effort`}
                </Label>
                <Select
                  value={currentEffort ?? NATIVE_CONFIG}
                  disabled={busy !== null}
                  onValueChange={(value) => void chooseEffort(harness, value)}
                >
                  <SelectTrigger id={`desktop-default-effort-${harness}-select`} className="w-56">
                    <SelectValue />
                  </SelectTrigger>
                  <SelectContent>
                    <SelectItem value={NATIVE_CONFIG}>{`Use my ${label} config`}</SelectItem>
                    {currentEffort && !efforts.some((option) => option.value === currentEffort) ? (
                      <SelectItem value={currentEffort}>{currentEffort}</SelectItem>
                    ) : null}
                    {efforts.map((option) => (
                      <SelectItem key={option.value} value={option.value}>
                        {option.label}
                      </SelectItem>
                    ))}
                  </SelectContent>
                </Select>
              </SettingRow>
            ) : null}
          </Fragment>
        )
      })}
      {error ? (
        <span className="pt-2 text-[11px] text-destructive" role="alert">
          {error}
        </span>
      ) : null}
    </SettingsSection>
  )
}

function SettingRow({
  children,
  className,
  testId,
}: {
  children: ReactNode
  className?: string
  testId?: string
}) {
  return (
    <div
      data-testid={testId}
      className={cn(
        'flex items-center justify-between gap-5 pt-3.5',
        className
      )}
    >
      {children}
    </div>
  )
}

function MobileCompanionPanel() {
  const { status, createOffer, removeDevice } = useMobileCompanion()
  const [operation, setOperation] = useState<string | null>(null)
  const [error, setError] = useState<string | null>(null)
  const [copied, setCopied] = useState(false)
  const [now, setNow] = useState(() => Date.now())
  const offer = status?.pendingOffer ?? null
  const remainingMs = offer ? Math.max(0, offer.expiresAt - now) : 0

  useEffect(() => {
    if (!offer) return
    setNow(Date.now())
    const timer = window.setInterval(() => setNow(Date.now()), 1000)
    return () => window.clearInterval(timer)
  }, [offer])

  const run = async (name: string, action: () => Promise<void>) => {
    setOperation(name)
    setError(null)
    try {
      await action()
    } catch (err) {
      setError(ipcErrorMessage(err))
    } finally {
      setOperation(null)
    }
  }
  const copyPairingCode = async (deepLink: string) => {
    await navigator.clipboard.writeText(deepLink)
    setCopied(true)
    window.setTimeout(() => setCopied(false), 1600)
  }

  return (
    <SettingsSection
      testId="desktop-mobile-companion"
      title="Mobile"
      description="Pair a phone on the same network to follow your local projects."
      action={
        <Button
          type="button"
          size="sm"
          disabled={operation !== null}
          onClick={() => void run('pairing', createOffer)}
        >
          {operation === 'pairing' ? 'Preparing…' : 'Pair a phone'}
        </Button>
      }
    >
      <SettingRow>
        <div className="grid gap-1">
          <strong className="text-xs font-medium text-foreground">Listener</strong>
          <span className="text-[11px] text-muted-foreground">
            {status?.listening
              ? `${status.listening.host}:${status.listening.port}`
              : 'not listening'}
          </span>
        </div>
      </SettingRow>
      {error ? (
        <Alert variant="destructive" className="mt-3">
          <AlertDescription>{error}</AlertDescription>
        </Alert>
      ) : null}
      {offer && remainingMs > 0 ? (
        <div className="mt-3 grid grid-cols-[auto_minmax(0,1fr)] items-start gap-4 rounded-lg border bg-muted p-3.5">
          <img
            src={offer.qrDataUrl}
            alt="Pairing QR code"
            className="size-40 rounded bg-white p-1"
          />
          <div className="grid min-w-0 gap-2">
            <span className="text-[11px] text-muted-foreground">
              Scan this code with the Noop mobile app.
            </span>
            <code className="truncate text-xs text-ink-secondary" title={offer.endpoint}>
              {offer.endpoint}
            </code>
            <span className="text-[11px] text-muted-foreground">
              Expires in {Math.floor(remainingMs / 60000)}:
              {String(Math.floor((remainingMs % 60000) / 1000)).padStart(2, '0')}
            </span>
            <div>
              <Button
                type="button"
                variant="outline"
                size="sm"
                onClick={() => void copyPairingCode(offer.deepLink)}
              >
                {copied ? 'Copied' : 'Copy pairing code'}
                <Copy size={13} aria-hidden="true" />
              </Button>
            </div>
          </div>
        </div>
      ) : null}
      {(status?.devices.length ?? 0) === 0 ? (
        <p className="pt-3.5 text-xs text-muted-foreground">No paired devices.</p>
      ) : (
        <div className="mt-3 divide-y divide-border-subtle rounded-lg border bg-card">
          {status!.devices.map((device) => (
            <div
              key={device.deviceId}
              className="flex items-center justify-between gap-3 px-3.5 py-2.5 text-xs"
            >
              <div className="grid min-w-0 gap-0.5">
                <strong className="truncate font-medium text-foreground">
                  {device.name}
                </strong>
                <span className="text-[11px] text-muted-foreground">
                  {device.lastSeenAt
                    ? `Last seen ${new Date(device.lastSeenAt).toLocaleString()}`
                    : 'Never connected'}
                </span>
              </div>
              <Button
                type="button"
                variant="ghost"
                size="sm"
                disabled={operation !== null}
                onClick={() =>
                  void run('removing', () => removeDevice(device.deviceId))
                }
              >
                <Trash2 size={13} aria-hidden="true" />
                Remove
              </Button>
            </div>
          ))}
        </div>
      )}
    </SettingsSection>
  )
}

function LocalAgentsPanel({
  snapshot,
  onManagedAgentsChanged,
  onRefresh,
}: {
  snapshot: DesktopLocalAgentSnapshot
  onManagedAgentsChanged: (agentIds: DesktopLocalAgentId[]) => void
  onRefresh: () => Promise<unknown>
}) {
  const [refreshing, setRefreshing] = useState(false)
  const [query, setQuery] = useState('')
  const [filter, setFilter] = useState<'installed' | 'all'>('installed')
  const refresh = async () => {
    setRefreshing(true)
    try {
      await onRefresh()
    } finally {
      setRefreshing(false)
    }
  }

  const installedCount = snapshot.agents.filter(
    (a) => a.availability === 'detected'
  ).length
  const visibleAgents = snapshot.agents.filter((agent) => {
    if (
      filter === 'installed' &&
      agent.availability !== 'detected'
    ) {
      return false
    }
    if (!query.trim()) return true
    const q = query.trim().toLowerCase()
    return (
      agent.name.toLowerCase().includes(q) ||
      agent.id.toLowerCase().includes(q) ||
      (agent.vendor?.toLowerCase().includes(q) ?? false) ||
      agent.summary.toLowerCase().includes(q)
    )
  })

  return (
    <SettingsSection
      testId="desktop-local-agents"
      tourId="harnesses"
      title={`Supported coding agents (${installedCount} ready / ${snapshot.agents.length} cataloged)`}
      description="All Orca-compatible structured and CLI coding agents managed from one unified UI."
      action={
        <Button
          type="button"
          variant="outline"
          size="sm"
          aria-label="Scan for local CLIs"
          disabled={refreshing}
          onClick={() => void refresh()}
        >
          <RefreshCw
            className={cn(refreshing && 'animate-spin')}
            size={13}
            aria-hidden="true"
          />
          {refreshing ? 'Scanning…' : 'Scan'}
        </Button>
      }
    >
      <div className="mt-3.5 flex flex-wrap items-center gap-2">
        <Input
          type="search"
          aria-label="Filter coding agents"
          placeholder="Search 44 agents (Codex, Claude, OpenCode, Pi, Gemini, Cursor, Aider, Goose…)"
          value={query}
          onChange={(e) => setQuery(e.target.value)}
          className="min-w-56 flex-1"
        />
        <ToggleGroup
          type="single"
          size="sm"
          value={filter}
          aria-label="Agent filter"
          onValueChange={(val) => {
            if (val === 'installed' || val === 'all') {
              setFilter(val)
            }
          }}
        >
          <ToggleGroupItem value="installed" data-active={filter === 'installed'}>
            Installed ({installedCount})
          </ToggleGroupItem>
          <ToggleGroupItem value="all" data-active={filter === 'all'}>
            All ({snapshot.agents.length})
          </ToggleGroupItem>
        </ToggleGroup>
      </div>
      <div className="mt-3 max-h-[400px] overflow-y-auto rounded-lg border bg-card">
        {visibleAgents.length === 0 ? (
          <p className="px-4 py-6 text-center text-xs text-muted-foreground">
            No coding agents match your filter.
          </p>
        ) : (
          visibleAgents.map((agent) => {
            const manageable = agent.management === 'supported'
            return (
              <LocalAgentRow
                key={agent.id}
                agent={agent}
                testId={`desktop-local-agent-${agent.id}`}
                note={
                  // A not-ready agent already says why on its status line.
                  agent.modelsError && !agent.readiness?.reason ? (
                    <p
                      className="mt-1 truncate text-[11px] leading-tight text-muted-foreground"
                      title={agent.modelsError}
                    >
                      Couldn't load models from the {agent.name} CLI.
                    </p>
                  ) : null
                }
                action={
                  manageable ? (
                    <LocalAgentSwitch
                      checked={agent.managed}
                      label={`Manage ${agent.name}`}
                      onChange={() => {
                        const next = agent.managed
                          ? snapshot.agents
                              .filter(
                                (entry) => entry.managed && entry.id !== agent.id
                              )
                              .map((entry) => entry.id)
                          : [
                              ...snapshot.agents
                                .filter((entry) => entry.managed)
                                .map((entry) => entry.id),
                              agent.id,
                            ]
                        onManagedAgentsChanged(next)
                      }}
                    />
                  ) : null
                }
              />
            )
          })
        )}
      </div>
    </SettingsSection>
  )
}

function UnifiedHarnessSkillsPanel({
  unifier,
  onSync,
}: {
  unifier: DesktopHarnessUnifierSnapshot
  onSync?: () => Promise<unknown>
}) {
  const [query, setQuery] = useState('')
  const [busy, setBusy] = useState(false)

  const handleSync = async () => {
    if (!onSync) return
    setBusy(true)
    try {
      await onSync()
    } finally {
      setBusy(false)
    }
  }

  const syncing = busy || unifier.syncing
  const q = query.trim().toLowerCase()

  const filteredSkills = unifier.skills.items.filter((sk) => {
    if (!q) return true
    return (
      sk.name.toLowerCase().includes(q) ||
      sk.slug.toLowerCase().includes(q) ||
      sk.description.toLowerCase().includes(q) ||
      sk.owners.some((o) => o.toLowerCase().includes(q))
    )
  })

  return (
    <SettingsSection
      testId="desktop-harness-unifier"
      title={`Unified Skills (${unifier.skills.totalLoaded} skills)`}
      description="Symlinks all global Agent Skills from your connected agent harnesses into ~/.noop/skills."
      action={
        onSync ? (
          <Button
            type="button"
            variant="outline"
            size="sm"
            disabled={syncing}
            onClick={() => void handleSync()}
          >
            <RefreshCw
              className={cn(syncing && 'animate-spin')}
              size={13}
              aria-hidden="true"
            />
            {syncing ? 'Unifying…' : 'Sync'}
          </Button>
        ) : undefined
      }
    >
      <div className="mt-3.5 flex flex-wrap items-center justify-between gap-2">
        <Input
          type="search"
          aria-label="Filter unified skills"
          placeholder="Filter symlinked skills…"
          value={query}
          onChange={(e) => setQuery(e.target.value)}
          className="min-w-48 flex-1 sm:max-w-xs"
        />
      </div>

      {unifier.error ? (
        <Alert variant="destructive" className="mt-3">
          <AlertDescription>{unifier.error}</AlertDescription>
        </Alert>
      ) : null}

      <div className="mt-3 max-h-[320px] divide-y divide-border-subtle overflow-y-auto rounded-lg border bg-card">
        {filteredSkills.length === 0 ? (
          <p className="px-4 py-6 text-center text-xs text-muted-foreground">
            {unifier.skills.totalLoaded === 0
              ? 'No global Agent Skills found to symlink yet.'
              : 'No skills match your filter.'}
          </p>
        ) : (
          filteredSkills.map((sk) => (
            <div
              key={sk.slug}
              className="flex flex-wrap items-start justify-between gap-3 px-3.5 py-2.5 text-xs"
              data-testid={`desktop-unified-skill-${sk.slug}`}
            >
              <div className="grid min-w-0 flex-1 gap-1">
                <div className="flex flex-wrap items-center gap-1.5">
                  <Sparkles
                    size={12}
                    className="shrink-0 text-primary"
                    aria-hidden="true"
                  />
                  <strong className="font-semibold text-foreground">
                    {sk.name}
                  </strong>
                  {sk.isSymlink ? (
                    <Badge
                      variant="outline"
                      className="inline-flex items-center gap-1 text-[10px]"
                    >
                      <Link2 size={10} aria-hidden="true" />
                      Symlink
                    </Badge>
                  ) : null}
                </div>
                {sk.description ? (
                  <span className="line-clamp-1 text-[11px] text-muted-foreground">
                    {sk.description}
                  </span>
                ) : null}
              </div>
              <div className="flex flex-wrap items-center gap-1">
                {sk.owners.map((owner) => (
                  <Badge
                    key={owner}
                    variant="secondary"
                    className="text-[10px]"
                  >
                    {owner}
                  </Badge>
                ))}
              </div>
            </div>
          ))
        )}
      </div>

      <div className="mt-2.5 flex flex-wrap items-center justify-between gap-2 text-[11px] text-muted-foreground">
        <code className="truncate">{unifier.skills.skillsDir}</code>
        {unifier.skills.cleanedStaleLinks > 0 ? (
          <span>Cleaned {unifier.skills.cleanedStaleLinks} stale symlinks</span>
        ) : null}
      </div>
    </SettingsSection>
  )
}

type AccountStatusTone = 'success' | 'warning' | 'danger' | 'muted'
type AccountStatusView = { tone: AccountStatusTone; text: string; title?: string }
type AccountAction = {
  label: string
  onSelect: () => void
  destructive?: boolean
}

function accountStatusView(
  status:
    | 'checking'
    | 'connected'
    | 'reauth_required'
    | 'expired'
    | 'unavailable'
    | 'unchecked',
  uncheckedText = 'Not checked'
): AccountStatusView {
  switch (status) {
    case 'connected':
      return { tone: 'success', text: 'Connected' }
    case 'reauth_required':
      return { tone: 'warning', text: 'Reauth required' }
    case 'expired':
      return { tone: 'danger', text: 'Expired' }
    case 'unavailable':
      return { tone: 'danger', text: 'Unavailable' }
    case 'checking':
      return { tone: 'muted', text: 'Checking…' }
    default:
      return { tone: 'muted', text: uncheckedText }
  }
}

function AccountStatus({ view }: { view: AccountStatusView }) {
  return (
    <span
      className="flex min-w-0 items-center gap-1.5 text-[11px] text-muted-foreground"
      title={view.title ?? view.text}
      data-status-tone={view.tone}
    >
      <span
        aria-hidden="true"
        className={cn(
          'size-1.5 shrink-0 rounded-full',
          view.tone === 'success' && 'bg-success',
          view.tone === 'warning' && 'bg-warning',
          view.tone === 'danger' && 'bg-destructive',
          view.tone === 'muted' && 'bg-muted-foreground/50'
        )}
      />
      <span className="truncate">{view.text}</span>
    </span>
  )
}

/**
 * Shared by every row in Agent accounts so columns line up across groups:
 * icon · name · usage ring · plan badge · status · menu.
 */
const accountRowGridClass =
  'grid grid-cols-[28px_minmax(0,1fr)_28px_80px_128px_28px] items-center gap-3'

function AccountRow({
  testId,
  accountRef,
  accountKind,
  icon,
  label,
  secondary,
  secondaryTitle,
  isDefault,
  status,
  usage,
  plan,
  trailing,
  actions,
  disabled,
  note,
}: {
  testId?: string
  accountRef?: string
  accountKind?: string
  icon: ReactNode
  label: string
  secondary?: ReactNode
  /** Full text for the hover tooltip when `secondary` is not a plain string. */
  secondaryTitle?: string
  isDefault?: boolean
  status: AccountStatusView
  /** Usage ring; the cell keeps its width when empty so rows line up. */
  usage?: ReactNode
  /** Plan badge; the cell keeps its width when empty. */
  plan?: ReactNode
  /** Inline control that takes the usage and plan cells (OpenCode connect). */
  trailing?: ReactNode
  actions: AccountAction[]
  disabled?: boolean
  note?: ReactNode
}) {
  return (
    <div
      data-testid={testId}
      data-account-ref={accountRef}
      data-account-kind={accountKind}
      className="py-2"
    >
      <div className={accountRowGridClass}>
        <span className="flex size-7 shrink-0 items-center justify-center rounded-md border bg-card text-muted-foreground">
          {icon}
        </span>
        {/* Secondary sits on its own line so the fixed columns never squeeze it to a stub. */}
        <div className="grid min-w-0 gap-0.5">
          <div className="flex min-w-0 items-center gap-2">
            <strong
              className="min-w-0 truncate text-xs font-medium text-foreground"
              title={typeof label === 'string' ? label : undefined}
            >
              {label}
            </strong>
            {isDefault ? (
              <Badge variant="outline" className="shrink-0 px-1.5 py-0 text-[10px]">
                Default
              </Badge>
            ) : null}
          </div>
          {secondary ? (
            <span
              className="min-w-0 truncate text-[11px] text-muted-foreground"
              title={
                secondaryTitle ??
                (typeof secondary === 'string' ? secondary : undefined)
              }
            >
              {secondary}
            </span>
          ) : null}
        </div>
        {trailing ? (
          <div className="col-span-2 flex justify-end">{trailing}</div>
        ) : (
          <>
            <div className="flex size-7 items-center justify-center">{usage}</div>
            <div className="flex min-w-0 items-center">{plan}</div>
          </>
        )}
        <AccountStatus view={status} />
        {actions.length > 0 ? (
          <DropdownMenu modal={false}>
            <DropdownMenuTrigger asChild>
              <Button
                type="button"
                variant="ghost"
                size="icon-xs"
                className="justify-self-end"
                aria-label={`Actions for ${label}`}
                disabled={disabled}
              >
                <MoreHorizontal aria-hidden="true" />
              </Button>
            </DropdownMenuTrigger>
            <DropdownMenuContent align="end">
              {actions.map((action) => (
                <DropdownMenuItem
                  key={action.label}
                  className={cn(action.destructive && 'text-destructive')}
                  onSelect={action.onSelect}
                >
                  {action.label}
                </DropdownMenuItem>
              ))}
            </DropdownMenuContent>
          </DropdownMenu>
        ) : (
          <span aria-hidden="true" />
        )}
      </div>
      {note ? <div className="mt-1 pl-10">{note}</div> : null}
    </div>
  )
}

function AgentAccountsGroup({
  testId,
  dataBusy,
  dataState,
  icon,
  name,
  hint,
  addLabel = 'Add account',
  addOpen,
  onAddOpenChange,
  children,
  addForm,
}: {
  testId: string
  dataBusy?: boolean
  dataState?: string
  icon: ReactNode
  name: string
  hint?: string
  addLabel?: string
  addOpen?: boolean
  onAddOpenChange?: (open: boolean) => void
  children: ReactNode
  addForm?: ReactNode
}) {
  return (
    <div
      data-testid={testId}
      data-busy={dataBusy}
      data-state={dataState}
      className="border-b border-border-subtle py-3 last:border-b-0"
    >
      <div className="flex items-center gap-2">
        <span className="text-primary">{icon}</span>
        <h3 className="text-xs font-semibold text-foreground">{name}</h3>
        {hint ? (
          <span className="min-w-0 truncate text-[11px] text-muted-foreground">
            {hint}
          </span>
        ) : null}
        {onAddOpenChange ? (
          <Button
            type="button"
            variant="ghost"
            size="sm"
            className="ml-auto"
            aria-expanded={addOpen}
            onClick={() => onAddOpenChange(!addOpen)}
          >
            <Plus size={13} aria-hidden="true" />
            {addLabel}
          </Button>
        ) : null}
      </div>
      <div className="mt-1 divide-y divide-border-subtle">{children}</div>
      {addOpen && addForm ? (
        <div className="mt-2 grid gap-3 rounded-lg border bg-card p-3">
          {addForm}
        </div>
      ) : null}
    </div>
  )
}

const ACCOUNT_AGENT_IDS = ['codex', 'claude', 'copilot', 'opencode'] as const

function AgentAccountsPanel({
  localAgents,
  codexAuth,
  claudeAuth,
  copilotAuth,
  openCodeAccess,
  onCodexAuthChanged,
  onClaudeAuthChanged,
  onCopilotAuthChanged,
}: {
  localAgents: DesktopLocalAgentSnapshot
  codexAuth: DesktopCodexAuthStatus
  claudeAuth: DesktopClaudeAuthStatus
  copilotAuth: DesktopCopilotAuthStatus
  openCodeAccess: DesktopOpenCodeAccessStatus
  onCodexAuthChanged: () => Promise<void>
  onClaudeAuthChanged: () => Promise<void>
  onCopilotAuthChanged: () => Promise<void>
}) {
  const managed = new Set(
    localAgents.agents
      .filter((agent) => agent.managed)
      .map((agent) => agent.id as string)
  )
  const shown = ACCOUNT_AGENT_IDS.filter((id) => managed.has(id))

  return (
    <SettingsSection
      testId="desktop-agent-accounts"
      title="Agent accounts"
      description="Accounts for the agents you have turned on."
    >
      {shown.length === 0 ? (
        <p className="pt-3.5 text-xs text-muted-foreground">
          Turn on Codex, Claude Code, Copilot, or OpenCode above to manage
          their accounts.
        </p>
      ) : null}
      {managed.has('codex') ? (
        <CodexAccessPanel
          status={codexAuth}
          onRuntimeCredentialChanged={onCodexAuthChanged}
        />
      ) : null}
      {managed.has('claude') ? (
        <ClaudeAccessPanel
          status={claudeAuth}
          onAccountsChanged={onClaudeAuthChanged}
        />
      ) : null}
      {managed.has('copilot') ? (
        <CopilotAccessPanel
          status={copilotAuth}
          onAccountsChanged={onCopilotAuthChanged}
        />
      ) : null}
      {managed.has('opencode') ? (
        <OpenCodeAccessPanel status={openCodeAccess} />
      ) : null}
    </SettingsSection>
  )
}

function OpenCodeAccessPanel({
  status,
}: {
  status: DesktopOpenCodeAccessStatus
}) {
  const [operation, setOperation] = useState<string | null>(null)
  const [error, setError] = useState<string | null>(null)
  const run = async (name: string, action: () => Promise<unknown>) => {
    setOperation(name)
    setError(null)
    try {
      await action()
    } catch (caught) {
      setError(ipcErrorMessage(caught, 'OpenCode access update failed.'))
    } finally {
      setOperation(null)
    }
  }
  const statusView: AccountStatusView =
    status.state === 'connected'
      ? { tone: 'success', text: 'Connected' }
      : status.state === 'waiting'
        ? { tone: 'muted', text: 'Waiting…' }
        : status.state === 'error'
          ? { tone: 'danger', text: 'Error' }
          : { tone: 'warning', text: 'Not connected' }

  return (
    <AgentAccountsGroup
      testId="desktop-opencode-access"
      dataState={status.state}
      icon={<Bot size={14} aria-hidden="true" />}
      name="OpenCode"
      hint="Signs in to GitHub Copilot inside Noop's OpenCode data home."
    >
      <AccountRow
        icon={<Github size={14} aria-hidden="true" />}
        label="GitHub Copilot"
        secondary={
          <span data-testid="desktop-opencode-access-state">
            {openCodeAccessDescription(status)}
          </span>
        }
        secondaryTitle={openCodeAccessDescription(status)}
        status={statusView}
        trailing={
          status.state === 'connected' ? (
            <Button
              type="button"
              variant="outline"
              size="sm"
              disabled={operation !== null}
              onClick={() =>
                void run('disconnect', () =>
                  window.noopDesktop.openCodeAccess.disconnect()
                )
              }
            >
              Disconnect
            </Button>
          ) : status.state === 'waiting' ? (
            <Button
              type="button"
              variant="outline"
              size="sm"
              disabled={operation !== null}
              onClick={() =>
                void run('cancel', () =>
                  window.noopDesktop.openCodeAccess.cancelLogin()
                )
              }
            >
              Cancel
            </Button>
          ) : (
            <Button
              type="button"
              size="sm"
              disabled={operation !== null}
              onClick={() =>
                void run('connect', () =>
                  window.noopDesktop.openCodeAccess.startLogin()
                )
              }
            >
              Connect
            </Button>
          )
        }
        actions={[]}
      />
      {status.state === 'waiting' ? (
        <div
          className="mt-2 flex flex-wrap items-center justify-between gap-3 rounded-lg border bg-muted p-3"
          data-testid="desktop-opencode-device-login"
        >
          <div className="grid gap-1">
            <span className="text-[11px] text-muted-foreground">
              Enter this code for GitHub Copilot
            </span>
            <code className="text-sm font-semibold tracking-wider text-foreground">
              {status.userCode}
            </code>
          </div>
          <Button
            type="button"
            variant="outline"
            size="sm"
            onClick={() =>
              void run('open-login', () =>
                window.noopDesktop.openCodeAccess.openLogin()
              )
            }
          >
            Open GitHub
            <ExternalLink size={14} aria-hidden="true" />
          </Button>
        </div>
      ) : null}
      {error ? (
        <Alert variant="destructive" className="mt-2">
          <AlertDescription>{error}</AlertDescription>
        </Alert>
      ) : null}
    </AgentAccountsGroup>
  )
}

function openCodeAccessDescription(status: DesktopOpenCodeAccessStatus) {
  switch (status.state) {
    case 'waiting':
      return new URL(status.verificationUrl).origin
    case 'connected':
      return 'OpenCode can start local agent turns.'
    case 'error':
      return status.message
    default:
      return 'Required before starting an OpenCode turn.'
  }
}

function ClaudeAccessPanel({
  status,
  onAccountsChanged,
}: {
  status: DesktopClaudeAuthStatus
  onAccountsChanged: () => Promise<void>
}) {
  const [apiKey, setApiKey] = useState('')
  const [label, setLabel] = useState('')
  const [oauthCode, setOauthCode] = useState('')
  const [addOpen, setAddOpen] = useState(false)
  const [operation, setOperation] = useState<string | null>(null)
  const [error, setError] = useState<string | null>(null)
  const local = status.accounts.find(account => account.kind === 'localCli')
  const [usage, setUsage] = useState<ClaudeUsage | null>(null)
  const [reload, setReload] = useState(0)
  useEffect(() => {
    let active = true
    setUsage(null)
    if (local?.email && !local.authHint) {
      void window.noopDesktop.claudeAuth.getUsage().then(
        value => { if (active) setUsage(value) },
        () => { if (active) setError('Could not read local Claude usage.') }
      )
    }
    return () => { active = false }
  }, [local?.email, local?.authHint, reload])
  const run = async (name: string, action: () => Promise<unknown>) => {
    setOperation(name)
    setError(null)
    try {
      await action()
      await onAccountsChanged()
    } catch (caught) {
      setError(ipcErrorMessage(caught, 'Claude access update failed.'))
    } finally {
      setOperation(null)
    }
  }
  const login = status.login
  const busy = operation !== null || login.state === 'verifying'

  return (
    <AgentAccountsGroup
      testId="desktop-claude-access"
      dataBusy={busy}
      icon={<Sparkles size={14} aria-hidden="true" />}
      name="Claude Code"
      hint="Uses your local Claude Code login by default."
      addOpen={addOpen}
      onAddOpenChange={setAddOpen}
      addForm={
        <>
          <div className="flex flex-wrap items-center justify-between gap-3">
            <span className="text-[11px] text-muted-foreground">
              Sign in to another Claude subscription.
            </span>
            <Button
              type="button"
              size="sm"
              disabled={operation !== null || login.state !== 'idle'}
              onClick={() =>
                void run('start-oauth', () =>
                  window.noopDesktop.claudeAuth.startOAuthLogin()
                )
              }
            >
              Sign in with Claude
            </Button>
          </div>
          <div className="grid gap-3 border-t border-border-subtle pt-3 sm:grid-cols-[140px_minmax(0,1fr)_auto] sm:items-end">
            <div className="grid gap-1.5">
              <Label htmlFor="desktop-claude-api-key-label">
                Label (optional)
              </Label>
              <Input
                id="desktop-claude-api-key-label"
                type="text"
                value={label}
                placeholder="Work"
                disabled={operation !== null}
                onChange={(event) => setLabel(event.target.value)}
              />
            </div>
            <div className="grid gap-1.5">
              <Label htmlFor="desktop-claude-api-key">Anthropic API key</Label>
              <Input
                id="desktop-claude-api-key"
                type="password"
                value={apiKey}
                placeholder="sk-ant-..."
                disabled={operation !== null}
                onChange={(event) => setApiKey(event.target.value)}
              />
            </div>
            <Button
              type="button"
              disabled={operation !== null || !apiKey.trim()}
              onClick={() =>
                void run('add', async () => {
                  await window.noopDesktop.claudeAuth.addAccount({
                    apiKey: apiKey.trim(),
                    ...(label.trim() ? { label: label.trim() } : {}),
                  })
                  setApiKey('')
                  setLabel('')
                })
              }
            >
              Add key
            </Button>
          </div>
        </>
      }
    >
      {status.accounts.length === 0 && login.state === 'idle' ? (
        <p
          className="py-2 text-[11px] text-muted-foreground"
          data-testid="desktop-claude-credential-required"
        >
          Install the Claude Code CLI and run `claude auth login`.
        </p>
      ) : null}
      {status.accounts.map((account) => {
        const actions: AccountAction[] = []
        if (account.kind === 'localCli' && account.email && !account.authHint) {
          actions.push({
            label: 'Refresh usage',
            onSelect: () => {
              setError(null)
              setReload(value => value + 1)
            },
          })
        }
        if (!account.isDefault) {
          actions.push({
            label: 'Make default',
            onSelect: () =>
              void run('set-default', () =>
                window.noopDesktop.claudeAuth.setDefault(account.accountRef)
              ),
          })
        }
        if (!account.isLocal) {
          actions.push({
            label: 'Remove',
            destructive: true,
            onSelect: () =>
              void run('remove', () =>
                window.noopDesktop.claudeAuth.remove(account.accountRef)
              ),
          })
        }
        return (
          <AccountRow
            key={account.accountRef}
            testId="desktop-claude-account"
            usage={account.kind === 'localCli' && usage ? <ClaudeQuotaRing usage={usage} /> : null}
            plan={account.kind === 'localCli' && usage?.planTier ? (
              <Badge variant="outline" className="max-w-full truncate capitalize">
                {usage.planTier.replaceAll('_', ' ')}
              </Badge>
            ) : null}
            accountRef={account.accountRef}
            accountKind={account.kind}
            icon={
              account.kind === 'localCli' ? (
                <Terminal size={14} aria-hidden="true" />
              ) : account.kind === 'oauth' ? (
                <UserRound size={14} aria-hidden="true" />
              ) : (
                <KeyRound size={14} aria-hidden="true" />
              )
            }
            label={account.label ?? account.email ?? account.accountRef}
            secondary={[
              account.kind === 'localCli'
                ? 'Local CLI'
                : account.kind === 'oauth'
                  ? 'Claude account'
                  : 'API key',
              account.kind === 'localCli' && usage?.planTier ? null : account.planType,
              account.authHint,
            ]
              .filter(Boolean)
              .join(' · ')}
            isDefault={account.isDefault}
            status={accountStatusView(account.status)}
            actions={actions}
            disabled={operation !== null}
            note={
              account.modelsError ? (
                <p
                  className="truncate text-[11px] text-muted-foreground"
                  title={account.modelsError}
                >
                  Couldn't load models from the Claude Code CLI.
                </p>
              ) : null
            }
          />
        )
      })}
      {login.state !== 'idle' ? (
        <div
          className="mt-2 grid gap-3 rounded-lg border bg-muted p-3"
          data-testid="desktop-claude-oauth-pending"
        >
          <p className="text-[11px] text-ink-secondary">
            Finish signing in in your browser, then paste the code it shows.
          </p>
          <div className="grid gap-1.5">
            <Label htmlFor="desktop-claude-oauth-code">Authorization code</Label>
            <Input
              id="desktop-claude-oauth-code"
              type="text"
              value={oauthCode}
              placeholder="Paste the code here"
              disabled={busy}
              onChange={(event) => setOauthCode(event.target.value)}
            />
          </div>
          <div className="flex flex-wrap justify-end gap-2">
            <Button
              type="button"
              variant="outline"
              size="sm"
              disabled={operation !== null}
              onClick={() =>
                void run('reopen-oauth', () =>
                  window.noopDesktop.claudeAuth.openOAuthLogin()
                )
              }
            >
              Open link again
            </Button>
            <Button
              type="button"
              variant="outline"
              size="sm"
              disabled={operation !== null}
              onClick={() =>
                void run('cancel-oauth', () =>
                  window.noopDesktop.claudeAuth.cancelOAuthLogin()
                )
              }
            >
              Cancel
            </Button>
            <Button
              type="button"
              size="sm"
              disabled={busy || !oauthCode.trim()}
              onClick={() =>
                void run('submit-oauth-code', async () => {
                  await window.noopDesktop.claudeAuth.submitOAuthCode(
                    oauthCode.trim()
                  )
                  setOauthCode('')
                })
              }
            >
              {login.state === 'verifying' ? 'Verifying…' : 'Confirm'}
            </Button>
          </div>
        </div>
      ) : null}
      {login.state === 'error' ? (
        <Alert variant="destructive" className="mt-2">
          <AlertDescription>{login.message}</AlertDescription>
        </Alert>
      ) : null}
      {error ? (
        <Alert variant="destructive" className="mt-2">
          <AlertDescription>{error}</AlertDescription>
        </Alert>
      ) : null}
    </AgentAccountsGroup>
  )
}

const COPILOT_PROVIDER_OPTIONS: ReadonlyArray<{
  value: DesktopCopilotProviderType
  label: string
}> = [
  { value: 'openai', label: 'OpenAI-compatible' },
  { value: 'azure', label: 'Azure' },
  { value: 'anthropic', label: 'Anthropic' },
  { value: 'google', label: 'Google' },
]

function CopilotAccessPanel({
  status,
  onAccountsChanged,
}: {
  status: DesktopCopilotAuthStatus
  onAccountsChanged: () => Promise<void>
}) {
  const [addOpen, setAddOpen] = useState(false)
  const [tokenLabel, setTokenLabel] = useState('')
  const [token, setToken] = useState('')
  const [byokOpen, setByokOpen] = useState(false)
  const [byokLabel, setByokLabel] = useState('')
  const [providerType, setProviderType] =
    useState<DesktopCopilotProviderType>('openai')
  const [baseUrl, setBaseUrl] = useState('')
  const [providerApiKey, setProviderApiKey] = useState('')
  const [model, setModel] = useState('')
  const [operation, setOperation] = useState<string | null>(null)
  const [error, setError] = useState<string | null>(null)
  const run = async (
    name: string,
    action: () => Promise<unknown>,
    restartsRuntime = true
  ) => {
    setOperation(name)
    setError(null)
    try {
      await action()
      if (restartsRuntime) await onAccountsChanged()
    } catch (caught) {
      setError(ipcErrorMessage(caught, 'Copilot access update failed.'))
    } finally {
      setOperation(null)
    }
  }
  const busy = operation !== null

  return (
    <AgentAccountsGroup
      testId="desktop-copilot-access"
      dataBusy={busy}
      icon={<Github size={14} aria-hidden="true" />}
      name="GitHub Copilot CLI"
      hint="Billed to your own Copilot plan or provider."
      addOpen={addOpen}
      onAddOpenChange={setAddOpen}
      addForm={
        <>
          <div className="grid gap-3 sm:grid-cols-[140px_minmax(0,1fr)_auto] sm:items-end">
            <div className="grid gap-1.5">
              <Label htmlFor="desktop-copilot-token-label">
                Label (optional)
              </Label>
              <Input
                id="desktop-copilot-token-label"
                type="text"
                value={tokenLabel}
                placeholder="Work"
                disabled={busy}
                onChange={(event) => setTokenLabel(event.target.value)}
              />
            </div>
            <div className="grid gap-1.5">
              <Label htmlFor="desktop-copilot-token">GitHub token</Label>
              <Input
                id="desktop-copilot-token"
                type="password"
                value={token}
                placeholder="github_pat_..."
                disabled={busy}
                onChange={(event) => setToken(event.target.value)}
              />
            </div>
            <Button
              type="button"
              disabled={busy || !token.trim()}
              onClick={() =>
                void run('add-token', async () => {
                  await window.noopDesktop.copilotAuth.addTokenAccount({
                    token: token.trim(),
                    ...(tokenLabel.trim() ? { label: tokenLabel.trim() } : {}),
                  })
                  setToken('')
                  setTokenLabel('')
                })
              }
            >
              Add token
            </Button>
          </div>
          <p className="text-[11px] text-muted-foreground">
            Fine-grained token with "Copilot Requests". Classic ghp_ tokens are
            not supported.
          </p>
          <Collapsible
            open={byokOpen}
            onOpenChange={setByokOpen}
            className="border-t border-border-subtle pt-3"
          >
            <CollapsibleTrigger className="inline-flex cursor-pointer items-center gap-1.5 text-xs font-medium text-muted-foreground transition-colors hover:text-foreground">
              <ChevronDown
                size={14}
                aria-hidden="true"
                className={cn('transition-transform', byokOpen && 'rotate-180')}
              />
              Custom provider instead
            </CollapsibleTrigger>
            <CollapsibleContent className="mt-3">
              <div className="grid gap-3 sm:grid-cols-2">
                <div className="grid gap-1.5">
                  <Label htmlFor="desktop-copilot-byok-label">
                    Label (optional)
                  </Label>
                  <Input
                    id="desktop-copilot-byok-label"
                    type="text"
                    value={byokLabel}
                    placeholder="Local Ollama"
                    disabled={busy}
                    onChange={(event) => setByokLabel(event.target.value)}
                  />
                </div>
                <div className="grid gap-1.5">
                  <Label>Provider type</Label>
                  <Select
                    value={providerType}
                    disabled={busy}
                    onValueChange={(value) =>
                      setProviderType(value as DesktopCopilotProviderType)
                    }
                  >
                    <SelectTrigger>
                      <SelectValue />
                    </SelectTrigger>
                    <SelectContent>
                      {COPILOT_PROVIDER_OPTIONS.map((option) => (
                        <SelectItem key={option.value} value={option.value}>
                          {option.label}
                        </SelectItem>
                      ))}
                    </SelectContent>
                  </Select>
                </div>
                <div className="grid gap-1.5">
                  <Label htmlFor="desktop-copilot-byok-base-url">Base URL</Label>
                  <Input
                    id="desktop-copilot-byok-base-url"
                    type="text"
                    value={baseUrl}
                    placeholder="https://api.example.com/v1"
                    disabled={busy}
                    onChange={(event) => setBaseUrl(event.target.value)}
                  />
                </div>
                <div className="grid gap-1.5">
                  <Label htmlFor="desktop-copilot-byok-model">Model</Label>
                  <Input
                    id="desktop-copilot-byok-model"
                    type="text"
                    value={model}
                    placeholder="gpt-5.4"
                    disabled={busy}
                    onChange={(event) => setModel(event.target.value)}
                  />
                </div>
                <div className="grid gap-1.5 sm:col-span-2">
                  <Label htmlFor="desktop-copilot-byok-api-key">
                    API key (optional for local providers)
                  </Label>
                  <Input
                    id="desktop-copilot-byok-api-key"
                    type="password"
                    value={providerApiKey}
                    disabled={busy}
                    onChange={(event) => setProviderApiKey(event.target.value)}
                  />
                </div>
                <div className="flex justify-end sm:col-span-2">
                  <Button
                    type="button"
                    disabled={busy || !baseUrl.trim() || !model.trim()}
                    onClick={() =>
                      void run('add-byok', async () => {
                        await window.noopDesktop.copilotAuth.addByokAccount({
                          providerType,
                          baseUrl: baseUrl.trim(),
                          model: model.trim(),
                          ...(providerApiKey.trim()
                            ? { apiKey: providerApiKey.trim() }
                            : {}),
                          ...(byokLabel.trim()
                            ? { label: byokLabel.trim() }
                            : {}),
                        })
                        setByokLabel('')
                        setBaseUrl('')
                        setProviderApiKey('')
                        setModel('')
                      })
                    }
                  >
                    Add provider
                  </Button>
                </div>
              </div>
            </CollapsibleContent>
          </Collapsible>
        </>
      }
    >
      {status.accounts.map((account) => {
        const actions: AccountAction[] = []
        if (!account.isDefault) {
          actions.push({
            label: 'Make default',
            onSelect: () =>
              void run(
                'set-default',
                () => window.noopDesktop.copilotAuth.setDefault(account.accountRef),
                false
              ),
          })
        }
        if (!account.isLocal) {
          actions.push({
            label: 'Remove',
            destructive: true,
            onSelect: () =>
              void run('remove', () =>
                window.noopDesktop.copilotAuth.remove(account.accountRef)
              ),
          })
        }
        const statusView = accountStatusView(
          account.status,
          account.statusDetail ?? 'Not checked'
        )
        return (
          <AccountRow
            key={account.accountRef}
            testId="desktop-copilot-account"
            accountRef={account.accountRef}
            accountKind={account.kind}
            icon={
              account.kind === 'localCli' ? (
                <Terminal size={14} aria-hidden="true" />
              ) : account.kind === 'token' ? (
                <Github size={14} aria-hidden="true" />
              ) : (
                <Server size={14} aria-hidden="true" />
              )
            }
            label={account.label}
            secondary={[
              account.kind === 'localCli' ? 'Uses the copilot CLI login' : account.detail,
              account.status === 'unchecked' ? null : account.statusDetail,
            ]
              .filter(Boolean)
              .join(' · ')}
            isDefault={account.isDefault}
            status={{
              ...statusView,
              title: account.kind === 'localCli' ? (account.detail ?? undefined) : undefined,
            }}
            usage={
              account.kind === 'token' && account.status === 'connected' ? (
                <CopilotQuotaRing quota={account.quota ?? null} />
              ) : undefined
            }
            actions={actions}
            disabled={busy}
          />
        )
      })}
      {error ? (
        <Alert variant="destructive" className="mt-2">
          <AlertDescription>{error}</AlertDescription>
        </Alert>
      ) : null}
    </AgentAccountsGroup>
  )
}

function DriverPreferenceSelect({
  preference,
  busy,
  onChange,
}: {
  preference: DesktopDriverPreferenceStatus
  busy: boolean
  onChange: (
    driverId: DesktopDriverPreferenceStatus['driverId']
  ) => Promise<void>
}) {
  const [operation, setOperation] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const disabled = operation || busy || preference.source === 'environment'

  return (
    <div className="grid justify-items-end gap-1.5 text-right">
      <div className="flex items-center gap-2.5">
        <Label htmlFor="desktop-driver-preference" className="text-xs">
          Default coordinator driver
        </Label>
        <Select
          value={preference.driverId}
          disabled={disabled}
          onValueChange={(value) => {
            const driverId = value as 'codex' | 'opencode' | 'claude'
            setOperation(true)
            setError(null)
            void onChange(driverId)
              .catch((caught) => {
                setError(ipcErrorMessage(caught, 'Driver selection failed.'))
              })
              .finally(() => setOperation(false))
          }}
        >
          <SelectTrigger
            id="desktop-driver-preference"
            data-testid="desktop-driver-preference"
            className="w-40"
          >
            <SelectValue />
          </SelectTrigger>
          <SelectContent>
            <SelectItem value="codex">Codex</SelectItem>
            <SelectItem value="claude">Claude Code</SelectItem>
            <SelectItem value="opencode">OpenCode</SelectItem>
          </SelectContent>
        </Select>
      </div>
      <span
        className="max-w-xs text-[11px] text-muted-foreground"
        data-testid="desktop-driver-preference-state"
      >
        {busy
          ? 'Updating active coordinator driver…'
          : preference.source === 'environment'
            ? 'Controlled by NOOP_DESKTOP_AGENT_DRIVER.'
            : 'All detected agents stay available for chats and bot teams.'}
      </span>
      {error ? (
        <span className="text-[11px] text-destructive" role="alert">
          {error}
        </span>
      ) : null}
    </div>
  )
}

function CodexAccessPanel({
  status,
  onRuntimeCredentialChanged,
}: {
  status: DesktopCodexAuthStatus
  onRuntimeCredentialChanged: () => Promise<void>
}) {
  const [apiKey, setApiKey] = useState('')
  const [addOpen, setAddOpen] = useState(false)
  const [operation, setOperation] = useState<string | null>(null)
  const [error, setError] = useState<string | null>(null)
  const accountLoginActive =
    status.login.state === 'waiting' || status.login.state === 'verifying'
  const hasByokProfile = status.accounts.some(
    (account) => account.kind === 'byok'
  )
  const run = async (
    name: string,
    action: () => Promise<unknown>,
    reconnect = false
  ) => {
    setOperation(name)
    setError(null)
    try {
      await action()
      if (reconnect) await onRuntimeCredentialChanged()
      setApiKey('')
    } catch (caught) {
      setError(ipcErrorMessage(caught, 'Codex access update failed.'))
    } finally {
      setOperation(null)
    }
  }

  return (
    <AgentAccountsGroup
      testId="desktop-codex-access"
      dataBusy={operation !== null}
      icon={<Bot size={14} aria-hidden="true" />}
      name="Codex"
      hint="Each profile keeps its own login."
      addOpen={addOpen}
      onAddOpenChange={setAddOpen}
      addForm={
        <>
          <div className="flex flex-wrap items-center justify-between gap-3">
            <span className="text-[11px] text-muted-foreground">
              Sign in with another ChatGPT account. Your existing Codex login
              is not changed.
            </span>
            {accountLoginActive ? (
              <Button
                type="button"
                size="sm"
                variant="outline"
                disabled={operation !== null}
                onClick={() =>
                  void run('cancel-login', () =>
                    window.noopDesktop.codexAuth.cancelDeviceLogin()
                  )
                }
              >
                Cancel
              </Button>
            ) : (
              <Button
                type="button"
                size="sm"
                disabled={operation !== null}
                onClick={() =>
                  void run('start-login', () =>
                    window.noopDesktop.codexAuth.startDeviceLogin()
                  )
                }
              >
                Sign in with ChatGPT
              </Button>
            )}
          </div>
          {!hasByokProfile ? (
            <form
              className="flex flex-wrap items-center justify-between gap-3 border-t border-border-subtle pt-3"
              onSubmit={(event) => {
                event.preventDefault()
                void run(
                  'save-key',
                  () =>
                    window.noopDesktop.codexAuth.saveApiKey({
                      provider: 'openai',
                      apiKey,
                    }),
                  true
                )
              }}
            >
              <span className="text-[11px] text-muted-foreground">
                Or add an OpenAI API key as a separate profile.
              </span>
              <div className="flex items-center gap-2">
                <Label className="sr-only" htmlFor="desktop-api-key">
                  OpenAI API key
                </Label>
                <Input
                  id="desktop-api-key"
                  data-testid="desktop-api-key"
                  type="password"
                  autoComplete="off"
                  placeholder="sk-…"
                  value={apiKey}
                  onChange={(event) => setApiKey(event.target.value)}
                  disabled={operation !== null}
                  className="w-56"
                />
                <Button
                  type="submit"
                  size="sm"
                  disabled={operation !== null || !apiKey}
                >
                  Save key
                </Button>
              </div>
            </form>
          ) : null}
        </>
      }
    >
      {status.requiresCredential ? (
        <p
          className="py-2 text-[11px] text-warning"
          data-testid="desktop-codex-credential-required"
        >
          Add a ChatGPT account or an OpenAI API key before starting a Codex
          turn.
        </p>
      ) : null}
      {status.accounts.map((account) => {
        const topModel = topCodexModelName(account.models)
        const actions: AccountAction[] = []
        if (!account.isDefault) {
          actions.push({
            label: 'Make default',
            onSelect: () =>
              void run('set-default', () =>
                window.noopDesktop.codexAuth.setDefault(account.accountRef)
              ),
          })
        }
        if (account.kind === 'chatgpt') {
          actions.push({
            label: account.isLocal ? 'Check again' : 'Reconnect',
            onSelect: () =>
              void run('reauth', () =>
                window.noopDesktop.codexAuth.reauth(account.accountRef)
              ),
          })
          if (!account.isLocal) {
            actions.push({
              label: 'Remove',
              destructive: true,
              onSelect: () =>
                void run(
                  'remove-account',
                  () => window.noopDesktop.codexAuth.remove(account.accountRef),
                  true
                ),
            })
          }
        }
        if (account.kind === 'byok') {
          actions.push({
            label: 'Remove key',
            destructive: true,
            onSelect: () =>
              void run(
                'clear-key',
                () => window.noopDesktop.codexAuth.clearApiKey(),
                true
              ),
          })
        }
        return (
          <AccountRow
            key={account.accountRef}
            testId="desktop-codex-account"
            accountRef={account.accountRef}
            accountKind={account.kind}
            icon={
              account.kind === 'byok' ? (
                <KeyRound size={14} aria-hidden="true" />
              ) : account.isLocal ? (
                <Terminal size={14} aria-hidden="true" />
              ) : (
                <UserRound size={14} aria-hidden="true" />
              )
            }
            label={
              account.email ??
              (account.isLocal ? 'Your Codex login' : account.accountRef)
            }
            secondaryTitle={[
              codexProfileKindLabel(account.kind),
              topModel ? `Top model ${topModel}` : null,
              account.kind === 'chatgpt' && account.accessTokenExpiresAt
                ? `Token expires ${new Date(account.accessTokenExpiresAt).toLocaleString()}`
                : null,
            ]
              .filter(Boolean)
              .join(' · ')}
            // Top model and token expiry stay in the tooltip; the row keeps
            // only the account kind so quota and plan fit on one line.
            secondary={codexProfileKindLabel(account.kind)}
            isDefault={account.isDefault}
            status={accountStatusView(account.status)}
            usage={<CodexQuotaRing account={account} />}
            plan={<CodexPlanBadge account={account} />}
            actions={actions}
            disabled={operation !== null || accountLoginActive}
            note={
              account.isLocal && account.status === 'reauth_required' ? (
                <span
                  className="text-[11px] text-warning"
                  data-testid="desktop-codex-local-login-hint"
                >
                  Not signed in. Run{' '}
                  <code className="rounded bg-muted px-1 py-0.5">
                    codex login
                  </code>{' '}
                  in a terminal, then choose Check again.
                </span>
              ) : null
            }
          />
        )
      })}
      {status.login.state === 'waiting' ||
      status.login.state === 'verifying' ? (
        <DeviceLoginPanel
          userCode={status.login.userCode}
          verificationUrl={status.login.verificationUrl}
        />
      ) : null}
      {status.login.state === 'error' ? (
        <Alert variant="destructive" className="mt-2">
          <AlertDescription>{status.login.message}</AlertDescription>
        </Alert>
      ) : null}
      {error ? (
        <Alert variant="destructive" className="mt-2">
          <AlertDescription>{error}</AlertDescription>
        </Alert>
      ) : null}
    </AgentAccountsGroup>
  )
}

function DeviceLoginPanel({
  userCode,
  verificationUrl,
}: {
  userCode: string
  verificationUrl: string
}) {
  const [copied, setCopied] = useState<'code' | 'link' | null>(null)
  const copy = async (kind: 'code' | 'link', value: string) => {
    try {
      await navigator.clipboard.writeText(value)
    } catch {
      if (kind === 'link') await window.noopDesktop.codexAuth.copyDeviceLoginUrl()
      else throw new Error('Could not copy the login code.')
    }
    setCopied(kind)
    window.setTimeout(() => setCopied(null), 1600)
  }
  return (
    <div
      className="mt-3 grid gap-3 rounded-lg border bg-muted p-3.5"
      data-testid="desktop-codex-device-login"
    >
      <div className="grid gap-1.5">
        <span className="text-[11px] text-muted-foreground">
          Enter this code for Codex
        </span>
        <div className="flex flex-wrap items-center gap-2">
          <code className="rounded border bg-card px-2.5 py-1 text-sm font-semibold tracking-wider text-foreground">
            {userCode}
          </code>
          <Button
            type="button"
            variant="outline"
            size="sm"
            onClick={() => void copy('code', userCode)}
          >
            {copied === 'code' ? 'Copied' : 'Copy code'}
            <Copy size={13} aria-hidden="true" />
          </Button>
        </div>
      </div>
      <div className="grid min-w-0 gap-1.5">
        <span className="text-[11px] text-muted-foreground">
          Open this link in the ChatGPT browser profile you want
        </span>
        <code
          className="truncate text-xs text-ink-secondary"
          title={verificationUrl}
        >
          {verificationUrl}
        </code>
        <p
          className="flex items-start gap-1.5 text-[11px] text-muted-foreground"
          data-testid="desktop-codex-device-login-tip"
        >
          <Info size={12} className="mt-px shrink-0" aria-hidden="true" />
          <span>
            Turn on{' '}
            <span className="text-foreground">
              Enable device code sign-in for Codex
            </span>{' '}
            in ChatGPT Settings → Security first, or sign-in stops with an
            error.
          </span>
        </p>
        <div className="flex flex-wrap items-center justify-end gap-2">
          <Button
            type="button"
            variant="outline"
            size="sm"
            data-testid="desktop-copy-codex-login-url"
            onClick={() => void copy('link', verificationUrl)}
          >
            {copied === 'link' ? 'Copied' : 'Copy link'}
            <Copy size={13} aria-hidden="true" />
          </Button>
          <Button
            type="button"
            variant="outline"
            size="sm"
            data-testid="desktop-open-codex-login-menu"
            onClick={() =>
              void window.noopDesktop.codexAuth.popupDeviceLoginBrowsers()
            }
          >
            Open in
            <ChevronDown size={13} aria-hidden="true" />
          </Button>
        </div>
      </div>
    </div>
  )
}

function SettingsLayout({
  title,
  description,
  nav,
  children,
  onBack,
}: {
  title: string
  description?: string
  /** The category nav: a column, or a scrolling row on top below 640px. */
  nav?: ReactNode
  children: ReactNode
  onBack: () => void
}) {
  return (
    <main
      className="@container col-span-full col-start-2 min-h-0 min-w-0 overflow-hidden bg-background"
      data-testid="desktop-settings"
    >
      <div className="flex h-full min-h-0 flex-col @min-[640px]:flex-row">
        {nav}
        <div className="relative min-h-0 min-w-0 flex-1 overflow-y-auto bg-background [scrollbar-gutter:stable]">
          <Button
            type="button"
            variant="ghost"
            size="icon-pill"
            className="absolute top-4 right-4 text-muted-foreground"
            aria-label="Back to agent"
            onClick={onBack}
          >
            <X />
          </Button>
          <div className="mx-auto max-w-[780px] px-[clamp(20px,5cqw,40px)] pt-12 pb-16">
            <header className="mb-7 pr-10">
              <h1 className="text-[22px] font-medium tracking-tight text-foreground">
                {title}
              </h1>
              {description && (
                <p className="mt-1.5 text-[13px] leading-relaxed text-muted-foreground">
                  {description}
                </p>
              )}
            </header>
            <div className="grid grid-cols-[minmax(0,1fr)] gap-4">{children}</div>
          </div>
        </div>
      </div>
    </main>
  )
}

function AccountPanel({
  auth,
  loginEnabled,
}: {
  auth: DesktopAuthStatus
  loginEnabled: boolean
}) {
  if (auth.state === 'signedIn') {
    return (
      <Card className="grid grid-cols-[44px_minmax(0,1fr)_auto] items-center gap-3.5 bg-inset p-5">
        <Avatar className="size-11">
          <AvatarFallback className="text-sm">
            {(auth.user?.name ?? auth.user?.email ?? 'N').slice(0, 1)}
          </AvatarFallback>
        </Avatar>
        <div className="min-w-0">
          <h2 className="truncate text-sm font-semibold text-foreground">
            {auth.user?.name ?? 'Noop account'}
          </h2>
          <p className="mt-1 truncate text-xs text-muted-foreground">
            {auth.user?.email ?? 'Signed in'}
          </p>
        </div>
        <Button
          type="button"
          variant="outline"
          data-testid="nav-user-menu-trigger"
          onClick={() => void window.noopDesktop.auth.signOut()}
        >
          <LogOut size={14} aria-hidden="true" />
          Sign out
        </Button>
      </Card>
    )
  }
  if (!loginEnabled) {
    return (
      <Card className="grid grid-cols-[44px_minmax(0,1fr)] items-center gap-3.5 bg-inset p-5">
        <Avatar className="size-11">
          <AvatarFallback>
            <UserRound size={20} aria-hidden="true" />
          </AvatarFallback>
        </Avatar>
        <div>
          <h2 className="text-sm font-semibold text-foreground">
            Local-only build
          </h2>
          <p className="mt-1 text-xs text-muted-foreground">
            Use your installed Codex or provide your own API credentials.
          </p>
        </div>
      </Card>
    )
  }
  return (
    <Card className="grid grid-cols-[44px_minmax(0,1fr)_auto] items-center gap-3.5 bg-inset p-5">
      <Avatar className="size-11">
        <AvatarFallback>
          <UserRound size={20} aria-hidden="true" />
        </AvatarFallback>
      </Avatar>
      <div>
        <h2 className="text-sm font-semibold text-foreground">Local mode</h2>
        <p className="mt-1 text-xs leading-relaxed text-muted-foreground">
          Sign in to use Noop. Your local projects and agent stay available
          without an account.
        </p>
      </div>
      <Button
        type="button"
        data-testid="desktop-sidebar-sign-in"
        disabled={auth.state === 'signingIn'}
        onClick={() => void window.noopDesktop.auth.openLogin()}
      >
        {auth.state === 'signingIn' ? 'Opening…' : 'Sign in'}
      </Button>
    </Card>
  )
}

function planTierVariant(
  tier: string
): 'success' | 'warning' | 'coral' | 'outline' {
  if (tier === 'plus') return 'success'
  if (tier === 'pro' || tier === 'prolite') return 'warning'
  if (
    tier === 'team' ||
    tier === 'business' ||
    tier === 'enterprise' ||
    tier === 'edu'
  ) {
    return 'coral'
  }
  return 'outline'
}

function updateTitle(update: DesktopUpdateStatus) {
  switch (update.phase) {
    case 'available':
      return `Version ${update.version} available`
    case 'downloading':
      return `Downloading ${Math.round(update.percent ?? 0)}%`
    case 'ready':
      return `Version ${update.version} ready`
    case 'installing':
      return 'Installing update'
    case 'error':
      return update.message ?? 'Update paused'
    case 'checking':
      return 'Checking for updates'
    default:
      return 'No updates available'
  }
}

function sourceLabel(
  source: DesktopAgentInventory['coordinator'] extends infer T
    ? T extends { source: infer S }
      ? S
      : never
    : never
) {
  return source === 'user'
    ? 'User'
    : 'Configured'
}

function sourceDetailLabel(source: 'explicit' | 'user') {
  return source === 'user' ? 'User installation' : 'Configured runtime'
}

function driverLabel(driverId: 'codex' | 'opencode' | 'claude') {
  if (driverId === 'codex') return 'Codex'
  if (driverId === 'claude') return 'Claude Code'
  return 'OpenCode (GitHub Copilot)'
}

const USAGE_BLUE = 'oklch(0.62 0.12 255)'
const USAGE_AMBER = 'oklch(0.78 0.13 75)'
const USAGE_RED = 'oklch(0.63 0.16 25)'

/**
 * Muted usage color: blue up to 50%, blends to amber at 75%, then to red at
 * 100%. Mixing in oklab keeps the midpoints soft instead of passing through
 * green.
 */
function usageColor(usedPercent: number, limitReached = false) {
  if (limitReached || usedPercent >= 100) return USAGE_RED
  if (usedPercent <= 50) return USAGE_BLUE
  if (usedPercent <= 75) {
    return `color-mix(in oklab, ${USAGE_AMBER} ${Math.round(((usedPercent - 50) / 25) * 100)}%, ${USAGE_BLUE})`
  }
  return `color-mix(in oklab, ${USAGE_RED} ${Math.round(((usedPercent - 75) / 25) * 100)}%, ${USAGE_AMBER})`
}

/** Thin usage bar in the same color scale as the ring. */
function UsageBar({ label, value }: { label: string; value: number }) {
  return (
    <Progress
      aria-label={label}
      value={value}
      className="h-1"
      indicatorClassName="bg-[var(--usage-color)]"
      style={{ '--usage-color': usageColor(value) } as CSSProperties}
    />
  )
}

const USAGE_RING_SIZE = 16
const USAGE_RING_STROKE = 2
const USAGE_RING_RADIUS = (USAGE_RING_SIZE - USAGE_RING_STROKE) / 2
const USAGE_RING_CIRCUMFERENCE = 2 * Math.PI * USAGE_RING_RADIUS

/**
 * Account usage ring, same look as the composer's context ring. Hover or
 * focus opens the details card.
 */
function UsageRing({
  testId,
  cardTestId,
  usedPercent,
  limitReached,
  label,
  children,
}: {
  testId: string
  cardTestId: string
  usedPercent: number | null
  limitReached: boolean
  label: string
  children: ReactNode
}) {
  const filled = Math.max(0, Math.min(100, usedPercent ?? 0))
  return (
    <HoverCard openDelay={120} closeDelay={150}>
      <HoverCardTrigger asChild>
        <button
          type="button"
          data-testid={testId}
          data-usage-percent={usedPercent === null ? undefined : Math.round(filled)}
          aria-label={label}
          className={cn(
            'flex size-7 cursor-default items-center justify-center rounded-md outline-none transition-colors hover:bg-accent focus-visible:ring-2 focus-visible:ring-ring/50'
          )}
          style={{ color: usageColor(filled, limitReached) }}
        >
          <svg
            width={USAGE_RING_SIZE}
            height={USAGE_RING_SIZE}
            viewBox={`0 0 ${USAGE_RING_SIZE} ${USAGE_RING_SIZE}`}
            aria-hidden="true"
            className="-rotate-90"
          >
            <circle
              cx={USAGE_RING_SIZE / 2}
              cy={USAGE_RING_SIZE / 2}
              r={USAGE_RING_RADIUS}
              fill="none"
              stroke="currentColor"
              strokeWidth={USAGE_RING_STROKE}
              className="text-muted-foreground opacity-30"
            />
            {filled > 0 ? (
              <circle
                cx={USAGE_RING_SIZE / 2}
                cy={USAGE_RING_SIZE / 2}
                r={USAGE_RING_RADIUS}
                fill="none"
                stroke="currentColor"
                strokeWidth={USAGE_RING_STROKE}
                strokeLinecap="round"
                strokeDasharray={USAGE_RING_CIRCUMFERENCE}
                strokeDashoffset={USAGE_RING_CIRCUMFERENCE * (1 - filled / 100)}
              />
            ) : null}
          </svg>
        </button>
      </HoverCardTrigger>
      <HoverCardContent
        data-testid={cardTestId}
        align="end"
        className="w-80 bg-muted p-3.5"
      >
        {children}
      </HoverCardContent>
    </HoverCard>
  )
}

function ClaudeQuotaRing({ usage }: { usage: ClaudeUsage }) {
  const windows = [['5-hour limit', usage.fiveHour], ['Weekly limit', usage.weekly]] as const
  const values = windows.flatMap(([, window]) => window ? [window.usedPercent] : [])
  const used = values.length ? Math.max(...values) : null
  return (
    <UsageRing
      testId="claude-quota-inline"
      cardTestId="claude-plan-popover"
      usedPercent={used}
      limitReached={used !== null && used >= 100}
      label={used === null ? 'Claude usage' : `Claude usage ${used}% used`}
    >
      <div className="grid gap-3 text-xs" data-testid="claude-account-quota">
        <div className="grid gap-3 rounded-lg border bg-card p-3">
          <strong>Claude subscription · all sessions</strong>
          {windows.map(([label, window]) => (
            <div key={label} className="grid gap-1">
              <div className="flex justify-between gap-4">
                <span>{label}</span>
                <strong className="tabular-nums">{window ? `${window.usedPercent}% used` : 'Unavailable'}</strong>
              </div>
              {window ? (
                <>
                  <UsageBar label={label} value={window.usedPercent} />
                  <span className="text-[11px] text-muted-foreground">
                    Resets {new Date(window.resetsAt).toLocaleString()}
                  </span>
                </>
              ) : null}
            </div>
          ))}
          <div className="text-[11px] text-muted-foreground">
            {usage.fetchedAt ? `Updated ${new Date(usage.fetchedAt).toLocaleString()}. ` : null}
            {usage.refreshFailed ? 'Claude could not refresh usage.' : null}
          </div>
        </div>
        <div className="grid gap-1 px-1">
          <strong>Noop · last 24 hours</strong>
          <span>{usage.recent.totalTokens.toLocaleString()} tokens including cache reads</span>
          <div className="grid max-h-36 gap-1 overflow-auto text-muted-foreground">
            {usage.recent.bots.map(row => (
              <div key={row.botId} className="flex justify-between gap-2">
                <span className="truncate">{row.botId ?? 'Direct sessions'}</span>
                <span className="tabular-nums">{row.totalTokens.toLocaleString()}</span>
              </div>
            ))}
          </div>
        </div>
      </div>
    </UsageRing>
  )
}

/** Codex usage ring: the most-used window of the main limit bucket. */
function CodexQuotaRing({
  account,
}: {
  account: DesktopCodexAuthStatus['accounts'][number]
}) {
  const quota = account.quota
  if (account.status !== 'connected' || !quota || quota.error) return null
  const hasWindow = (bucket: (typeof quota.buckets)[number]) =>
    !!(bucket.primary || bucket.secondary)
  const bucket =
    quota.buckets.find((candidate) => candidate.limitId === 'codex' && hasWindow(candidate)) ??
    quota.buckets.find(hasWindow)
  if (!bucket) return null
  const used = Math.max(
    ...[bucket.primary, bucket.secondary].map((window) =>
      window ? Math.min(100, Math.max(0, window.usedPercent)) : 0
    )
  )
  return (
    <UsageRing
      testId="codex-quota-inline"
      cardTestId="codex-plan-popover"
      usedPercent={used}
      limitReached={bucket.reached !== null}
      label={`Codex usage ${Math.round(used)}% used`}
    >
      <CodexAccountQuota account={account} />
    </UsageRing>
  )
}

/** Copilot usage ring: premium requests used out of the monthly entitlement. */
function CopilotQuotaRing({
  quota,
}: {
  quota: NonNullable<DesktopCopilotAuthStatus['accounts'][number]['quota']> | null
}) {
  if (!quota) return null
  if (
    !quota.premiumUnlimited &&
    (quota.premiumRemaining === null || quota.premiumEntitlement === null)
  ) {
    return null
  }
  const reset = quota.resetDate
    ? new Date(`${quota.resetDate}T00:00:00Z`).toLocaleDateString(undefined, {
        month: 'short',
        day: 'numeric',
        timeZone: 'UTC',
      })
    : null
  const entitlement = quota.premiumEntitlement ?? 0
  const used = quota.premiumUnlimited
    ? 0
    : Math.max(0, entitlement - (quota.premiumRemaining ?? 0))
  const usedPercent = quota.premiumUnlimited
    ? 0
    : entitlement > 0
      ? (used / entitlement) * 100
      : 100
  const balance = quota.premiumUnlimited
    ? 'Unlimited'
    : `${used} / ${entitlement} used`
  return (
    <UsageRing
      testId="copilot-quota-inline"
      cardTestId="copilot-quota-popover"
      usedPercent={usedPercent}
      limitReached={false}
      label={`Premium requests ${balance}`}
    >
      <div className="grid gap-3 text-xs" data-testid="copilot-account-quota">
        <div className="grid gap-2 rounded-lg border bg-card p-3">
          <div className="flex justify-between gap-4">
            <strong className="font-semibold text-foreground">
              Premium requests
            </strong>
            <strong className="tabular-nums">{balance}</strong>
          </div>
          {quota.premiumUnlimited ? null : (
            <UsageBar
              label="Premium requests used"
              value={Math.min(100, usedPercent)}
            />
          )}
          {reset && reset !== 'Invalid Date' ? (
            <span className="text-[11px] text-muted-foreground">
              Resets {reset}
            </span>
          ) : null}
        </div>
        {quota.plan ? (
          <span className="text-[11px] text-muted-foreground">
            Copilot plan: {quota.plan}
          </span>
        ) : null}
      </div>
    </UsageRing>
  )
}

function CodexPlanBadge({
  account,
}: {
  account: DesktopCodexAuthStatus['accounts'][number]
}) {
  const { tier, label } = codexAccountBadge(account)
  return (
    <Badge
      data-testid="codex-plan-badge"
      variant={planTierVariant(tier)}
      data-tier={tier}
      title={label}
      className={cn(
        'max-w-full truncate px-2.5 py-0.5 font-semibold',
        tier === 'unknown' && 'border-dashed opacity-80'
      )}
    >
      {label}
    </Badge>
  )
}

function CodexAccountQuota({
  account,
}: {
  account: DesktopCodexAuthStatus['accounts'][number]
}) {
  const quota = account.quota
  const stale = !!quota && Date.now() - Date.parse(quota.fetchedAt) > 120_000
  return (
    <div className="grid gap-3 text-xs" data-testid="codex-account-quota">
      {!quota || quota.error || account.status !== 'connected' ? (
        <p className="text-muted-foreground">
          {quota?.error ??
            'Usage limits unavailable until this account is connected.'}
        </p>
      ) : null}
      {stale ? (
        <p className="text-muted-foreground">
          Last known usage · waiting for an update
        </p>
      ) : null}
      {quota?.buckets.map((bucket) => (
        <div
          key={bucket.limitId}
          className="grid gap-2 rounded-lg border bg-card p-3"
        >
          <div className="flex items-center justify-between gap-2">
            <strong className="font-semibold text-foreground">
              {bucket.limitName ?? bucket.limitId}
            </strong>
            {bucket.reached ? (
              <Badge variant="destructive">Limit reached</Badge>
            ) : null}
          </div>
          {(
            [
              ['primary', bucket.primary],
              ['secondary', bucket.secondary],
            ] as const
          ).map(([key, window]) => {
            if (!window) return null
            const mins = window.windowDurationMins
            const label =
              mins === null
                ? `${key === 'primary' ? 'Primary' : 'Secondary'} window`
                : mins % 1440 === 0
                  ? `${mins / 1440}-day limit`
                  : mins % 60 === 0
                    ? `${mins / 60}-hour limit`
                    : `${mins}-minute limit`
            const used = Math.min(100, Math.max(0, window.usedPercent))
            return (
              <div key={key} className="grid gap-1">
                <div className="flex justify-between gap-4">
                  <span className="text-muted-foreground">{label}</span>
                  <strong className="tabular-nums">
                    {Math.round(used)}% used
                  </strong>
                </div>
                <UsageBar label={`${label} used`} value={used} />
                <span className="text-[11px] text-muted-foreground">
                  {window.resetsAt
                    ? `Resets ${new Date(window.resetsAt * 1000).toLocaleString()}`
                    : 'Reset time unavailable'}
                </span>
              </div>
            )
          })}
          {!bucket.primary && !bucket.secondary ? (
            <span className="text-muted-foreground">
              Window usage unavailable
            </span>
          ) : null}
          {bucket.credits ? (
            <span className="text-[11px] text-muted-foreground">
              {bucket.credits.unlimited
                ? 'Unlimited credits'
                : bucket.credits.balance !== null
                  ? `Credits: ${bucket.credits.balance}`
                  : bucket.credits.hasCredits
                    ? 'Credits available'
                    : 'No extra credits'}
            </span>
          ) : null}
        </div>
      ))}
      {quota ? (
        <span className="text-[11px] text-muted-foreground">
          Updated {new Date(quota.fetchedAt).toLocaleTimeString()} · refreshes
          every minute
        </span>
      ) : null}
    </div>
  )
}

// --- Approval rules (W5) ---
/** Noop's "always allow commands starting with <prefix>" rules, added from approval cards. */
function ApprovalRulesPanel() {
  const [rules, setRules] = useState<DesktopApprovalRule[] | null>(null)
  const [busyRuleId, setBusyRuleId] = useState<string | null>(null)
  const [error, setError] = useState<string | null>(null)

  useEffect(() => {
    let cancelled = false
    window.noopDesktop.approvalRules
      .list()
      .then((next) => {
        if (!cancelled) setRules(next)
      })
      .catch((caught: unknown) => {
        if (!cancelled) setError(ipcErrorMessage(caught, 'Could not load approval rules.'))
      })
    return () => {
      cancelled = true
    }
  }, [])

  const remove = async (ruleId: string) => {
    setBusyRuleId(ruleId)
    setError(null)
    try {
      setRules(await window.noopDesktop.approvalRules.remove(ruleId))
    } catch (caught) {
      setError(ipcErrorMessage(caught, 'Could not remove the approval rule.'))
    } finally {
      setBusyRuleId(null)
    }
  }

  return (
    <SettingsSection
      testId="desktop-approval-rules"
      title="Approval rules"
      description="Commands you chose to always allow. Matching commands run without asking; Noop never edits harness settings."
    >
      {error ? (
        <Alert variant="destructive" className="mt-3">
          <AlertDescription>{error}</AlertDescription>
        </Alert>
      ) : null}
      {rules === null ? null : rules.length === 0 ? (
        <p className="pt-3.5 text-xs text-muted-foreground">
          No rules yet. Choose “Always allow” on a command approval to add one.
        </p>
      ) : (
        <div className="mt-3 divide-y divide-border-subtle rounded-lg border bg-card">
          {rules.map((rule) => (
            <div
              key={rule.id}
              data-testid="desktop-approval-rule-row"
              className="flex items-center justify-between gap-3 px-3.5 py-2.5 text-xs"
            >
              <div className="grid min-w-0 gap-0.5">
                <code className="truncate font-medium text-foreground">{rule.prefix}</code>
                <span
                  className="truncate text-[11px] text-muted-foreground"
                  title={rule.projectRoot ?? undefined}
                >
                  {rule.projectRoot
                    ? (rule.projectRoot.split(/[\\/]/).filter(Boolean).at(-1) ?? rule.projectRoot)
                    : 'All projects'}
                </span>
              </div>
              <Button
                type="button"
                variant="ghost"
                size="sm"
                disabled={busyRuleId !== null}
                onClick={() => void remove(rule.id)}
              >
                <Trash2 size={13} aria-hidden="true" />
                Remove
              </Button>
            </div>
          ))}
        </div>
      )}
    </SettingsSection>
  )
}
