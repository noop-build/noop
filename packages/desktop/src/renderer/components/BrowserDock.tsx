import { useEffect } from 'react'
import { useDesktopWorkspace } from '../hooks/useDesktopWorkspace'
import { applyRendererTheme } from '../theme'
import { BrowserPane } from './BrowserPane'

/** SPIKE: the renderer of the native UI's Browser tab window (`?view=browser-dock`). */
export function BrowserDock() {
  const workspace = useDesktopWorkspace()
  useEffect(() => {
    void window.noopDesktop.appearance.get().then((status) => applyRendererTheme(status.theme))
    return window.noopDesktop.appearance.onChange((status) => applyRendererTheme(status.theme))
  }, [])
  return (
    <div className="flex h-screen min-h-0 flex-col overflow-y-auto bg-sidebar text-foreground">
      <BrowserPane
        workspace={workspace.status}
        operation={workspace.operation}
        error={workspace.error}
        onStart={() => void workspace.startPreview().catch(() => undefined)}
        onStop={() => void workspace.stopPreview().catch(() => undefined)}
        onSendAgent={async () => false}
      />
    </div>
  )
}
