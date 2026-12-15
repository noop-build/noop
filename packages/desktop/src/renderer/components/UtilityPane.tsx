import type { DesktopWorkspaceStatus } from '../../shared/desktop-api'
import { BrowserPane } from './BrowserPane'

export type UtilityTab = 'browser'

export function UtilityPanel({
  tab,
  workspace,
  workspaceOperation,
  workspaceError,
  onStartPreview,
  onStopPreview,
  onSendAgent,
}: {
  tab: UtilityTab
  workspace: DesktopWorkspaceStatus | null
  workspaceOperation: string | null
  workspaceError: string | null
  onStartPreview: () => void
  onStopPreview: () => void
  onSendAgent: (message: string) => Promise<boolean>
}) {
  return (
    <div
      className="min-h-0 flex-1 overflow-y-auto"
      data-testid="desktop-utility-panel"
    >
      {tab === 'browser' ? (
        <BrowserPane
          workspace={workspace}
          operation={workspaceOperation}
          error={workspaceError}
          onStart={onStartPreview}
          onStop={onStopPreview}
          onSendAgent={onSendAgent}
        />
      ) : null}
    </div>
  )
}
