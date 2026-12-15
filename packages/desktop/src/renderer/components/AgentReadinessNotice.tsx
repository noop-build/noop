import { Loader2, X } from 'lucide-react'
import { Dialog as DialogPrimitive } from 'radix-ui'
import { useState } from 'react'
import { Button } from '@/components/ui/button'
import { Input } from '@/components/ui/input'
import type { DesktopLocalAgentStatus } from '../../shared/desktop-api'
import { ipcErrorMessage } from '@noop-build/unified-chat-ui'

/**
 * The fix buttons under a not-ready agent row; the state itself is on the
 * row's status line. Nothing here starts a sign-in except the Sign in button.
 */
export function AgentReadinessNotice({ agent }: { agent: DesktopLocalAgentStatus }) {
  const readiness = agent.readiness
  // Main owns the sign-in, so a remounted row still shows it.
  const signingIn = agent.signingIn === true
  const [keyEnvName, setKeyEnvName] = useState<string | null>(null)

  // Only a not-ready result has a reason; a re-check keeps it, so the buttons
  // stay in place (disabled) while checking and the row does not jump.
  if (!signingIn && !readiness?.reason) return null
  const checking = readiness?.state === 'checking'

  const fixes = readiness?.fixes ?? []
  const canLogin = fixes.some((fix) => fix.kind === 'login')
  const keyFixes = fixes.flatMap((fix) => (fix.kind === 'api-key' ? [fix.envName] : []))

  return (
    <div className="mt-1" data-testid={`agent-readiness-${agent.id}`}>
      {/* Signing in swaps the buttons for a same-height row. */}
      {signingIn ? (
        <div className="flex flex-wrap items-center gap-1.5">
          <span className="inline-flex items-center gap-1.5 text-[11px] leading-tight text-muted-foreground">
            <Loader2 className="size-3 animate-spin" aria-hidden="true" />
            Complete sign-in in your browser…
          </span>
          <Button
            type="button"
            size="xs"
            variant="ghost"
            onClick={() => void window.noopDesktop.agents.cancelSignIn(agent.id)}
          >
            Cancel
          </Button>
        </div>
      ) : (
        <div className="flex flex-wrap items-center gap-1.5">
          {canLogin ? (
            <Button
              type="button"
              size="xs"
              variant="outline"
              disabled={checking}
              onClick={() => void window.noopDesktop.agents.signIn(agent.id).catch(() => undefined)}
            >
              Sign in
            </Button>
          ) : null}
          {keyFixes.map((envName) => (
            <Button
              key={envName}
              type="button"
              size="xs"
              variant="outline"
              disabled={checking}
              title={keyFixes.length > 1 ? envName : undefined}
              onClick={() => setKeyEnvName(envName)}
            >
              Add API key
            </Button>
          ))}
          <Button
            type="button"
            size="xs"
            variant="ghost"
            disabled={checking}
            onClick={() => void window.noopDesktop.agents.checkReadiness([agent.id])}
          >
            {/* The label stays the same while checking so the button keeps its width. */}
            Check again
          </Button>
        </div>
      )}
      <AgentApiKeyDialog
        agent={agent}
        envName={keyEnvName}
        onClose={() => setKeyEnvName(null)}
      />
    </div>
  )
}

function AgentApiKeyDialog({
  agent,
  envName,
  onClose,
}: {
  agent: DesktopLocalAgentStatus
  envName: string | null
  onClose: () => void
}) {
  const [value, setValue] = useState('')
  const [saving, setSaving] = useState(false)
  const [error, setError] = useState<string | null>(null)

  const close = () => {
    setValue('')
    setError(null)
    onClose()
  }

  const save = async () => {
    if (!envName || !value.trim() || saving) return
    setSaving(true)
    setError(null)
    try {
      await window.noopDesktop.agents.setApiKey({ agentId: agent.id, envName, value })
      close()
    } catch (caught) {
      setError(ipcErrorMessage(caught))
    } finally {
      setSaving(false)
    }
  }

  return (
    <DialogPrimitive.Root
      open={envName !== null}
      onOpenChange={(open) => {
        if (!open && !saving) close()
      }}
    >
      <DialogPrimitive.Portal>
        <DialogPrimitive.Overlay className="fixed inset-0 z-50 bg-black/55 backdrop-blur-[1px]" />
        <DialogPrimitive.Content
          data-testid="agent-api-key-dialog"
          className="fixed top-1/2 left-1/2 z-50 w-[min(440px,calc(100vw-32px))] -translate-x-1/2 -translate-y-1/2 rounded-xl border border-border bg-card p-5 text-card-foreground shadow-2xl outline-none"
        >
          <form
            onSubmit={(event) => {
              event.preventDefault()
              void save()
            }}
          >
            <div className="flex items-start justify-between gap-3">
              <div className="min-w-0">
                <DialogPrimitive.Title className="text-sm font-semibold text-foreground">
                  Add {envName} for {agent.name}
                </DialogPrimitive.Title>
                <DialogPrimitive.Description className="mt-1 text-xs text-muted-foreground">
                  Stored encrypted on this Mac and passed to {agent.name} whenever Noop starts it.
                </DialogPrimitive.Description>
              </div>
              <DialogPrimitive.Close asChild>
                <Button
                  type="button"
                  variant="ghost"
                  size="icon-xs"
                  aria-label="Cancel"
                  disabled={saving}
                >
                  <X className="size-4" />
                </Button>
              </DialogPrimitive.Close>
            </div>
            <Input
              type="password"
              autoFocus
              autoComplete="off"
              spellCheck={false}
              aria-label={envName ?? undefined}
              placeholder="Paste API key"
              value={value}
              disabled={saving}
              onChange={(event) => setValue(event.target.value)}
              className="mt-4"
            />
            {error ? <p className="mt-2 text-xs text-destructive">{error}</p> : null}
            <div className="mt-4 flex justify-end gap-2">
              <Button type="button" variant="ghost" size="sm" onClick={close} disabled={saving}>
                Cancel
              </Button>
              <Button type="submit" size="sm" disabled={saving || !value.trim()}>
                {saving ? <Loader2 className="size-3.5 animate-spin" aria-hidden="true" /> : null}
                Save
              </Button>
            </div>
          </form>
        </DialogPrimitive.Content>
      </DialogPrimitive.Portal>
    </DialogPrimitive.Root>
  )
}
