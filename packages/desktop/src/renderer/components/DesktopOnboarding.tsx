import { useEffect, useState } from 'react'
import { Alert, AlertDescription } from '@/components/ui/alert'
import { Button } from '@/components/ui/button'
import { cn } from '@/lib/utils'
import type {
  DesktopAppearanceStatus,
  DesktopLocalAgentSnapshot,
} from '../../shared/desktop-api'
import {
  isDarkDesktopTheme,
  type DesktopLocalAgentId,
  type DesktopThemeId,
} from '../../shared/local-agents'
import { applyRendererTheme } from '../theme'
import { LocalAgentRow, LocalAgentSwitch } from './LocalAgentRow'
import { NoopMark } from './NoopMark'
import { AI_MEMORY_NOTICE } from './ai-memory-notice'
import { ipcErrorMessage } from '@noop-build/unified-chat-ui'

export function DesktopOnboarding({
  appearance,
  onComplete,
}: {
  appearance: DesktopAppearanceStatus
  onComplete: (status: DesktopAppearanceStatus) => void
}) {
  const [step, setStep] = useState<'appearance' | 'agents'>('appearance')
  const [theme, setTheme] = useState<DesktopThemeId>(appearance.theme)
  const [snapshot, setSnapshot] = useState<DesktopLocalAgentSnapshot | null>(
    null
  )
  const [managedAgentIds, setManagedAgentIds] = useState<DesktopLocalAgentId[]>(
    appearance.managedAgentIds
  )
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState<string | null>(null)
  // ai-memory is wired only when the user turns it on here.
  const [memoryEnabled, setMemoryEnabled] = useState(false)

  useEffect(() => {
    applyRendererTheme(theme)
  }, [theme])

  useEffect(() => {
    if (step !== 'agents') return
    let active = true
    setSnapshot(null)
    const started = Date.now()
    void window.noopDesktop.agents
      .discoverLocal({ refresh: true })
      .then(async (next) => {
        const remaining = 700 - (Date.now() - started)
        if (remaining > 0) {
          await new Promise((resolve) => window.setTimeout(resolve, remaining))
        }
        if (!active) return
        setSnapshot(next)
        const detectedIds = next.agents
          .filter(
            (agent) => agent.detected && agent.management === 'supported'
          )
          .map((agent) => agent.id)
        setManagedAgentIds(detectedIds)
        if (detectedIds.length > 0) {
          void window.noopDesktop.agents
            .checkReadiness(detectedIds)
            .catch(() => undefined)
        }
      })
      .catch((caught) => {
        if (!active) return
        setError(ipcErrorMessage(caught, 'Could not probe local agents.'))
      })
    return () => {
      active = false
    }
  }, [step])

  // Readiness checks publish `checking`, then their results.
  useEffect(() => {
    if (step !== 'agents') return
    return window.noopDesktop.agents.onLocalAgentsChange((next) =>
      setSnapshot((current) => (current ? next : current))
    )
  }, [step])

  const chooseTheme = async (nextTheme: DesktopThemeId) => {
    setTheme(nextTheme)
    applyRendererTheme(nextTheme)
    try {
      await window.noopDesktop.appearance.setTheme(nextTheme)
    } catch {
      // Keep the local preview even if persistence fails mid-wizard.
    }
  }

  const finish = async () => {
    setBusy(true)
    setError(null)
    try {
      const status = await window.noopDesktop.appearance.completeOnboarding({
        theme,
        managedAgentIds,
        memoryEnabled,
      })
      applyRendererTheme(status.theme)
      onComplete(status)
    } catch (caught) {
      setError(ipcErrorMessage(caught, 'Could not finish setup.'))
    } finally {
      setBusy(false)
    }
  }

  const detectedAgents =
    snapshot?.agents.filter((agent) => agent.detected) ?? []

  return (
    <main
      className="grid h-full w-full place-items-center overflow-y-auto bg-deep px-6 py-8 text-foreground"
      data-testid="desktop-onboarding"
    >
      {/* Window drag strip: macOS has no native title bar (main.ts hiddenInset). */}
      <div className="app-drag fixed inset-x-0 top-0 h-8" aria-hidden="true" />
      <div className="grid w-full max-w-[720px] gap-7">
        <div className="flex items-center gap-2.5">
          <NoopMark size={28} label />
        </div>
        <div className="flex gap-2" aria-hidden="true">
          <span
            data-active={step === 'appearance'}
            className={cn(
              'h-1 w-7 rounded-full transition-colors',
              step === 'appearance' ? 'bg-primary' : 'bg-border'
            )}
          />
          <span
            data-active={step === 'agents'}
            className={cn(
              'h-1 w-7 rounded-full transition-colors',
              step === 'agents' ? 'bg-primary' : 'bg-border'
            )}
          />
        </div>
        {step === 'appearance' ? (
          <>
            <div>
              <h1 className="mt-2 text-[28px] leading-tight font-semibold tracking-tight text-foreground">
                Choose how Noop should look
              </h1>
              <p className="mt-2 max-w-[52ch] text-sm leading-relaxed text-ink-secondary">
                Pick a theme now. You can change it later in Settings. Local
                agent work stays on this computer either way.
              </p>
            </div>
            <div
              className="grid grid-cols-1 gap-3 min-[721px]:grid-cols-2"
              role="radiogroup"
              aria-label="Appearance"
            >
              <ThemeCard
                theme="dark"
                selected={theme === 'dark'}
                title="Dark"
                description="Deep neutral grays for late-night sessions."
                onSelect={() => void chooseTheme('dark')}
              />
              <ThemeCard
                theme="dim"
                selected={theme === 'dim'}
                title="Dim"
                description="A softer, lighter dark with lower contrast."
                onSelect={() => void chooseTheme('dim')}
              />
              <ThemeCard
                theme="light"
                selected={theme === 'light'}
                title="Light"
                description="Clean white surfaces for daytime reading."
                onSelect={() => void chooseTheme('light')}
              />
              <ThemeCard
                theme="warm"
                selected={theme === 'warm'}
                title="Warm"
                description="Soft beige paper tones that are easier on the eyes."
                onSelect={() => void chooseTheme('warm')}
              />
            </div>
            <div className="flex justify-end gap-2">
              <Button
                type="button"
                size="lg"
                data-testid="desktop-onboarding-continue"
                onClick={() => setStep('agents')}
              >
                Continue
              </Button>
            </div>
          </>
        ) : (
          <>
            <div>
              <h1 className="mt-2 text-[28px] leading-tight font-semibold tracking-tight text-foreground">
                Agents on this computer
              </h1>
              <p className="mt-2 max-w-[52ch] text-sm leading-relaxed text-ink-secondary">
                Choose which local CLIs Noop should manage.
              </p>
            </div>
            {snapshot && detectedAgents.length === 0 ? (
              <div
                className="rounded-xl border bg-card p-4 text-xs text-muted-foreground"
                data-testid="desktop-onboarding-no-agents"
              >
                No local agent CLIs found. You can add them later in Settings.
              </div>
            ) : snapshot ? (
              <div className="max-h-[360px] overflow-y-auto rounded-xl border bg-card">
                {detectedAgents.map((agent) => {
                  const manageable = agent.management === 'supported'
                  const selected = managedAgentIds.includes(agent.id)
                  return (
                    <LocalAgentRow
                      key={agent.id}
                      agent={agent}
                      selected={manageable && selected}
                      testId={`desktop-onboarding-agent-${agent.id}`}
                      action={
                        manageable ? (
                          <LocalAgentSwitch
                            checked={selected}
                            label={`Manage ${agent.name}`}
                            onChange={() => {
                              setManagedAgentIds((current) =>
                                current.includes(agent.id)
                                  ? current.filter((id) => id !== agent.id)
                                  : [...current, agent.id]
                              )
                            }}
                          />
                        ) : null
                      }
                    />
                  )
                })}
              </div>
            ) : (
              <div
                className="grid gap-2.5 rounded-xl border bg-card p-4"
                data-testid="desktop-onboarding-scan"
              >
                <strong className="text-xs font-semibold text-foreground">
                  Scanning local CLIs
                </strong>
                <span className="text-xs text-muted-foreground">
                  PATH, login shell, and common install locations.
                </span>
                <div
                  className="h-1 overflow-hidden rounded-full bg-border-subtle"
                  aria-hidden="true"
                >
                  <i className="block h-full w-2/5 rounded-full bg-primary animate-indeterminate" />
                </div>
              </div>
            )}
            <div
              className="flex items-start justify-between gap-4 rounded-xl border bg-card p-4"
              data-testid="desktop-onboarding-memory"
            >
              <div className="grid gap-1">
                <strong className="text-xs font-semibold text-foreground">
                  Memory
                </strong>
                <span className="text-xs leading-relaxed text-muted-foreground">
                  {AI_MEMORY_NOTICE}
                </span>
              </div>
              <LocalAgentSwitch
                checked={memoryEnabled}
                label="Turn on memory"
                onChange={() => setMemoryEnabled((current) => !current)}
              />
            </div>
            {error ? (
              <Alert variant="destructive">
                <AlertDescription>{error}</AlertDescription>
              </Alert>
            ) : null}
            <div className="flex justify-end gap-2">
              <Button
                type="button"
                variant="outline"
                size="lg"
                onClick={() => setStep('appearance')}
              >
                Back
              </Button>
              <Button
                type="button"
                size="lg"
                data-testid="desktop-onboarding-finish"
                disabled={busy || !snapshot}
                onClick={() => void finish()}
              >
                {busy ? 'Saving…' : 'Continue to Noop'}
              </Button>
            </div>
          </>
        )}
      </div>
    </main>
  )
}

function ThemeCard({
  theme,
  selected,
  title,
  description,
  onSelect,
}: {
  theme: DesktopThemeId
  selected: boolean
  title: string
  description: string
  onSelect: () => void
}) {
  const isDark = isDarkDesktopTheme(theme)
  return (
    <button
      type="button"
      role="radio"
      aria-checked={selected}
      data-selected={selected}
      data-testid={`desktop-onboarding-theme-${theme}`}
      onClick={onSelect}
      className={cn(
        'grid min-h-11 cursor-pointer gap-3 rounded-xl border bg-card p-3 text-left text-foreground transition-colors outline-none hover:bg-accent focus-visible:ring-2 focus-visible:ring-ring/50',
        selected && 'border-primary ring-1 ring-primary'
      )}
    >
      <span
        data-preview={theme}
        className="h-[92px] overflow-hidden rounded-lg border border-border-subtle"
        style={{
          background: `var(--preview-${theme}-canvas)`,
          color: isDark ? 'var(--preview-dark-ink)' : 'var(--preview-light-ink)',
        }}
      >
        <span
          className="flex h-5 items-center gap-1 border-b px-2"
          style={{
            background: `var(--preview-${theme}-chrome)`,
            borderColor: `var(--preview-${theme}-line)`,
          }}
        >
          <i className="h-1 w-7 rounded-full bg-current opacity-30" />
          <i className="h-1 w-7 rounded-full bg-current opacity-30" />
        </span>
        <span
          className="grid h-[calc(100%-20px)] grid-cols-[20px_1fr]"
          style={{
            background: `var(--preview-${theme}-body)`,
          }}
        >
          <span
            className="border-r"
            style={{
              background: `var(--preview-${theme}-chrome)`,
              borderColor: `var(--preview-${theme}-line)`,
            }}
          />
        </span>
      </span>
      <div className="grid gap-0.5">
        <strong className="text-[13px] font-semibold text-foreground">
          {title}
        </strong>
        <span className="text-[11px] text-muted-foreground">{description}</span>
      </div>
    </button>
  )
}
