import 'noop-ui/styles.css'
import './base.css'
import { useChat } from '@ai-sdk/react'
import { lastAssistantMessageIsCompleteWithApprovalResponses } from 'ai'
import { CalendarSearch } from 'lucide-react'
import {
  ChatComposer,
  ChatMessages,
  ChatRoot,
  ToolStatusLine,
  type ChatComposerHandle,
  type ChatDataPartRenderers,
  type ChatToolRenderers,
} from 'noop-ui'
import { Button, Popover, PopoverContent, PopoverTrigger } from 'noop-ui/ui'
import { StrictMode, useEffect, useRef, useState } from 'react'
import { createRoot } from 'react-dom/client'
import { ScriptedTransport, type SmokeMessage } from './transport'

type Approval = { id: string; approved: boolean; reason?: string }
declare global {
  interface Window {
    __smoke: { approvals: Approval[]; sent: SmokeMessage[][]; addFiles?: (files: File[]) => void }
  }
}
window.__smoke = { approvals: [], sent: [] }
const transport = new ScriptedTransport((messages) => window.__smoke.sent.push(messages))

const tools: ChatToolRenderers<SmokeMessage> = {
  findSlots: ({ part }) =>
    part.state === 'output-available' ? (
      <ToolStatusLine icon={<CalendarSearch />}>Found {part.output.slots.length} free slots</ToolStatusLine>
    ) : undefined,
}

// Host markup with the host's own Tailwind utilities and element styles.
const dataParts: ChatDataPartRenderers<SmokeMessage> = {
  appointment: ({ data }) => (
    <div data-testid="host-card" className="rounded-md border border-line bg-surface p-3 text-base text-fg">
      <p className="m-0 font-semibold">{data.patient}</p>
      <p className="m-0 text-muted">
        {data.start} · {data.practitioner} · {data.appointmentId}
      </p>
      <input data-testid="host-input" defaultValue="Note" aria-label="Note" />
    </div>
  ),
}

function App() {
  const [theme, setTheme] = useState<'host' | 'dark'>('host')
  const composer = useRef<ChatComposerHandle>(null)
  // Stands in for a host drop zone around the whole chat.
  useEffect(() => {
    window.__smoke.addFiles = (files) => composer.current?.addFiles(files)
  }, [])
  const { messages, status, error, sendMessage, stop, regenerate, addToolApprovalResponse } = useChat<SmokeMessage>({
    transport,
    sendAutomaticallyWhen: lastAssistantMessageIsCompleteWithApprovalResponses,
  })
  return (
    <main className="mx-auto flex max-w-[760px] flex-col gap-3 p-4">
      <header className="flex items-center justify-between">
        <h1 className="m-0 text-lg">Ask Macey</h1>
        <button type="button" onClick={() => setTheme(theme === 'host' ? 'dark' : 'host')}>
          {theme === 'host' ? 'Dark' : 'Host'}
        </button>
      </header>
      <ChatRoot data-testid="chat-root" theme={theme} scheme={theme === 'host' ? 'light' : undefined} className="flex flex-col gap-4 rounded-lg p-4">
        <ChatMessages<SmokeMessage>
          messages={messages}
          status={status}
          error={error}
          onToolApproval={(response) => {
            window.__smoke.approvals.push(response)
            void addToolApprovalResponse(response)
          }}
          onRegenerate={() => void regenerate()}
          tools={tools}
          dataParts={dataParts}
          emptyState={<p className="text-muted">Ask about patients, bookings or stock.</p>}
        />
        <ChatComposer
          ref={composer}
          status={status}
          onStop={stop}
          accept="image/*,application/pdf"
          onSubmit={({ text, files }) => sendMessage({ text, files })}
          placeholder="Ask Macey"
          toolbar={
            <Popover>
              <PopoverTrigger asChild>
                <Button size="sm" variant="ghost">
                  Model
                </Button>
              </PopoverTrigger>
              <PopoverContent data-testid="model-popover">Simulated model</PopoverContent>
            </Popover>
          }
        />
      </ChatRoot>
    </main>
  )
}

createRoot(document.getElementById('root')!).render(
  <StrictMode>
    <App />
  </StrictMode>,
)
