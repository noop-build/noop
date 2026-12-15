import { StrictMode } from 'react'
import { createRoot } from 'react-dom/client'
import { DesktopApp } from './components/DesktopApp'
import { DesktopUpdateNotice } from './components/DesktopUpdateNotice'
import { FullDiskAccessTip } from './components/FullDiskAccessTip'
import './styles/tailwind.css'

const rootElement = document.getElementById('root')

if (!rootElement) {
  throw new Error('Missing #root element for Noop Desktop renderer.')
}

createRoot(rootElement).render(
  <StrictMode>
    <DesktopApp />
    <div className="fixed right-4 bottom-11 z-50 flex flex-col items-end gap-2">
      <FullDiskAccessTip />
      <DesktopUpdateNotice />
    </div>
  </StrictMode>
)
