// noop-ui's stylesheet first: Desktop's own utilities (tailwind.css) come later and win on equal specificity.
import 'noop-ui/styles.css'
import { StrictMode } from 'react'
import { createRoot } from 'react-dom/client'
import { BrowserDock } from './components/BrowserDock'
import { DesktopApp } from './components/DesktopApp'
import { DesktopUpdateNotice } from './components/DesktopUpdateNotice'
import { FullDiskAccessTip } from './components/FullDiskAccessTip'
import './styles/tailwind.css'

const rootElement = document.getElementById('root')

if (!rootElement) {
  throw new Error('Missing #root element for Noop Desktop renderer.')
}

createRoot(rootElement).render(
  // SPIKE: the native UI's Browser tab window renders only the browser.
  new URLSearchParams(location.search).get('view') === 'browser-dock' ? (
    <StrictMode>
      <BrowserDock />
    </StrictMode>
  ) : <StrictMode>
    <DesktopApp />
    <div className="fixed right-4 bottom-11 z-50 flex flex-col items-end gap-2">
      <FullDiskAccessTip />
      <DesktopUpdateNotice />
    </div>
  </StrictMode>
)
