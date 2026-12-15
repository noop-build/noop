import { useEffect, useState } from 'react'
import { Button } from '@/components/ui/button'
import { Progress } from '@/components/ui/progress'
import type { DesktopUpdateStatus } from '../../shared/desktop-api'

const DISABLED_UPDATE_STATUS: DesktopUpdateStatus = {
  phase: 'disabled',
  version: null,
  percent: null,
  message: null,
}

function updateCopy(status: DesktopUpdateStatus) {
  switch (status.phase) {
    case 'available':
      return {
        title: `Noop ${status.version} is available`,
        detail: 'Download it now and install when you are ready.',
      }
    case 'downloading':
      return {
        title: `Downloading Noop ${status.version}`,
        detail: `${Math.round(status.percent ?? 0)}% complete`,
      }
    case 'ready':
      return {
        title: `Noop ${status.version} is ready`,
        detail: 'Installing restarts Noop after the local runtime stops safely.',
      }
    case 'installing':
      return {
        title: `Installing Noop ${status.version}`,
        detail: 'Stopping the local runtime before restart…',
      }
    case 'error':
      return {
        title: `Noop ${status.version} update paused`,
        detail: status.message ?? 'The update could not continue.',
      }
    default:
      return null
  }
}

export function DesktopUpdateNotice() {
  const [status, setStatus] = useState<DesktopUpdateStatus>(
    DISABLED_UPDATE_STATUS
  )

  useEffect(() => {
    let active = true
    let eventCount = 0
    const unsubscribe = window.noopDesktop.updates.onStatusChange((next) => {
      eventCount += 1
      setStatus(next)
    })
    const snapshotFence = eventCount
    void window.noopDesktop.updates
      .getStatus()
      .then((snapshot) => {
        if (active && eventCount === snapshotFence) setStatus(snapshot)
      })
      .catch(() => {
        if (active) setStatus(DISABLED_UPDATE_STATUS)
      })
    return () => {
      active = false
      unsubscribe()
    }
  }, [])

  const copy = updateCopy(status)
  if (!copy || (status.phase === 'error' && !status.version)) return null

  const action =
    status.phase === 'available'
      ? {
          label: 'Download update',
          run: () => window.noopDesktop.updates.download(),
        }
      : status.phase === 'ready'
        ? {
            label: 'Install and restart',
            run: () => window.noopDesktop.updates.install(),
          }
        : status.phase === 'error'
          ? {
              label: 'Check again',
              run: () => window.noopDesktop.updates.check(),
            }
          : null

  return (
    <aside
      data-testid="desktop-update-notice"
      aria-live="polite"
      className="flex w-88 max-w-[calc(100vw-2rem)] flex-col gap-2.5 rounded-lg border bg-card/95 p-3.5 text-card-foreground shadow-md backdrop-blur"
    >
      <div className="grid gap-1">
        <strong className="text-xs font-semibold text-foreground">{copy.title}</strong>
        <span className="text-[11px] leading-snug text-muted-foreground">{copy.detail}</span>
      </div>
      {status.phase === 'downloading' ? (
        <Progress
          value={status.percent ?? 0}
          aria-label="Update download progress"
        />
      ) : null}
      {action ? (
        <div className="flex justify-end">
          <Button
            type="button"
            size="sm"
            onClick={() => void action.run()}
          >
            {action.label}
          </Button>
        </div>
      ) : null}
    </aside>
  )
}
