import { useMemo, useState } from 'react'
import { createRoot } from 'react-dom/client'
import {
  ConversationWorkspace,
  UnifiedChatComposer,
  catalogAgentModels,
  createUnifiedAgentProtocolClient,
  defaultChatAccentForThread,
  parseCanonicalModelId,
  parseTeamMessages,
  useUnifiedAgentChat,
  type AgentHarnessId,
  type ConversationWorkspaceProps,
  type UnifiedAgentTransport,
  type UnifiedCodexAccountSummary
} from '@noop-build/unified-chat-ui'
import '@noop-build/unified-chat-ui/styles.css'
import './embedded-chat.css'

type Chat = {
  threadId: string
  projectId: string
  accountRef: string | null
  harness: AgentHarnessId
  name?: string
  modelRef: string | null
  modelCatalog: NonNullable<ConversationWorkspaceProps['modelCatalog']>
  codexModels?: UnifiedCodexAccountSummary['models']
  claudeModels?: ConversationWorkspaceProps['claudeModels']
  testModelCap: 'luna' | null
}

function post(message: object) {
  window.ReactNativeWebView.postMessage(JSON.stringify(message))
}

const pending = new Map<
  string | number,
  {
    resolve: (result: unknown) => void
    reject: (error: Error) => void
  }
>()
let stream:
  | {
      notify: Parameters<UnifiedAgentTransport['subscribe']>[1]
      error: (message: string) => void
      end?: () => void
    }
  | undefined

// Desktop owns the handshake and the thread. Only chat operations cross the paired connection.
const client = createUnifiedAgentProtocolClient({
  transport: {
    async send(request) {
      if (!('id' in request)) return
      const { id, method, params } = request
      const result =
        method === 'initialize'
          ? {}
          : await new Promise((resolve, reject) => {
              pending.set(id, { resolve, reject })
              post({ type: 'request', id, method, input: params })
            })
      return { jsonrpc: '2.0', id, result }
    },
    subscribe({ cursor }, notify, error, end) {
      stream = { notify, error, end }
      post({ type: 'subscribe', cursor })
      return () => {
        stream = undefined
        post({ type: 'unsubscribe' })
      }
    }
  }
})

type Mic = { enabled: boolean; recording: boolean; processing: boolean }
function EmbeddedChat({ chat, draft, mic }: { chat: Chat; draft: string; mic: Mic }) {
  const { harness, accountRef, modelCatalog, testModelCap, threadId } = chat
  const agentModels = useMemo(() => catalogAgentModels(modelCatalog), [modelCatalog])
  const [models, setModels] = useState(() => ({
    [harness]: parseCanonicalModelId(chat.modelRef ?? '')?.model ?? chat.modelRef ?? undefined
  }))
  const workspace = useUnifiedAgentChat({
    client,
    singleThreadId: threadId,
    projectId: chat.projectId,
    modelsByAgent: models,
    accountRef,
    agentModels,
    testModelCap,
    codexAccounts:
      chat.codexModels && accountRef
        ? [{ accountRef, models: chat.codexModels, email: null, status: 'connected' }]
        : [],
    claudeAccounts:
      chat.claudeModels && accountRef
        ? [{ accountRef: accountRef.replace(/^claude:/, ''), models: chat.claudeModels }]
        : []
  })
  if (!workspace.selectedThread || workspace.phase !== 'ready') {
    return <p role="status">{workspace.error ?? 'Opening chat…'}</p>
  }
  return (
    <ConversationWorkspace
      thread={workspace.selectedThread}
      draftState={[draft, updateDraft]}
      renderComposer={({ defaultComposerProps }) => (
        <UnifiedChatComposer
          {...defaultComposerProps}
          showDictation={mic.enabled}
          onDictationToggle={() => post({ type: 'dictate' })}
          isDictating={mic.recording}
          dictationDisabled={mic.processing}
        />
      )}
      activeAgentId={harness}
      messageTargetName={chat.name}
      accentColor={defaultChatAccentForThread(threadId)}
      approvals={workspace.pendingApprovals}
      ruleApprovals={workspace.ruleApprovals}
      userInputs={workspace.pendingUserInputs}
      usage={workspace.usage}
      operation={workspace.operation}
      error={workspace.error}
      retryNotices={workspace.retryNotices}
      streamDisconnected={workspace.streamDisconnected}
      onSend={workspace.sendTurn}
      onSteer={workspace.selectedThread.capabilities.canSteer ? workspace.steerTurn : undefined}
      onInterrupt={workspace.interrupt}
      onClearGoal={workspace.clearGoal}
      onFork={
        workspace.selectedThread.capabilities.canFork
          ? async (options) => {
              const fork = await workspace.fork(options)
              if (fork) post({ type: 'fork', threadId: fork })
            }
          : undefined
      }
      renderUserMessage={(text) => {
        const messages = parseTeamMessages(text)
        if (!messages) return null
        return (
          <details className="text-sm text-muted-foreground">
            <summary>
              {messages.length === 1 ? '1 team message' : `${messages.length} team messages`}
            </summary>
            {messages.map((message) => (
              <p key={message.id} className="mt-2 whitespace-pre-wrap wrap-anywhere">
                <strong>{message.sender}</strong> {message.body}
              </p>
            ))}
          </details>
        )
      }}
      onApproval={workspace.respondApproval}
      onUserInput={workspace.respondUserInput}
      models={workspace.codexModels}
      claudeModels={workspace.claudeModels}
      agentModels={agentModels}
      modelCatalog={modelCatalog}
      testModelCap={testModelCap}
      selectedModelId={
        harness === 'codex' ? (workspace.selectedCodexModel?.id ?? null) : (models[harness] ?? null)
      }
      onSelectModel={(id) => {
        if (harness === 'codex') workspace.selectThreadModel(id)
        setModels({ [harness]: id })
      }}
    />
  )
}

type Frame =
  | { type: 'open'; chat: Chat }
  | { type: 'draft'; text: string }
  | ({ type: 'mic' } & Mic)
  | { type: 'theme'; theme: 'light' | 'dark' }
  | { type: 'reply'; id: string | number; result?: unknown; error?: string }
  | { type: 'batch'; events: import('../types').AgentProtocolEvent[]; cursor: string }
  | { type: 'ended' }
  | { type: 'error'; message: string }

declare global {
  interface Window {
    ReactNativeWebView: { postMessage: (value: string) => void }
    receiveChat: (frame: Frame) => void
  }
}

// WKWebView inline documents expose getRandomValues but lack the secure-context UUID helper.
if (!crypto.randomUUID) {
  crypto.randomUUID = () => {
    const bytes = crypto.getRandomValues(new Uint8Array(16))
    bytes[6] = (bytes[6] & 15) | 64
    bytes[8] = (bytes[8] & 63) | 128
    const hex = Array.from(bytes, (value) => value.toString(16).padStart(2, '0')).join('')
    return `${hex.slice(0, 8)}-${hex.slice(8, 12)}-${hex.slice(12, 16)}-${hex.slice(16, 20)}-${hex.slice(20)}` as ReturnType<
      Crypto['randomUUID']
    >
  }
}

document.addEventListener('click', (event) => {
  const link = event.target instanceof Element ? event.target.closest('a') : null
  const href = link?.getAttribute('href')
  if (!href) return
  if (/^\/(?!\/)/.test(href) || /^[A-Za-z]:[\\/]/.test(href)) {
    event.preventDefault()
    post({ type: 'file', path: href })
  } else if (/^https?:\/\//i.test(href)) {
    event.preventDefault()
    post({ type: 'link', url: href })
  }
})

// Inline documents have no clipboard permission. Native handles explicit copy actions.
Object.defineProperty(navigator, 'clipboard', {
  value: { writeText: async (text: string) => post({ type: 'copy', text }) }
})
let chat: Chat
let draft = ''
let mic: Mic = { enabled: false, recording: false, processing: false }
const root = createRoot(document.getElementById('root')!)
function updateDraft(next: React.SetStateAction<string>) {
  draft = typeof next === 'function' ? next(draft) : next
  post({ type: 'draft', text: draft })
  root.render(<EmbeddedChat chat={chat} draft={draft} mic={mic} />)
}

window.receiveChat = (frame) => {
  switch (frame.type) {
    case 'theme':
      document.documentElement.dataset.theme = frame.theme
      break
    case 'open':
    case 'draft':
    case 'mic':
      if (frame.type === 'open') chat = frame.chat
      if (frame.type === 'draft') draft = frame.text
      if (frame.type === 'mic') mic = frame
      root.render(<EmbeddedChat chat={chat} draft={draft} mic={mic} />)
      break
    case 'reply': {
      const request = pending.get(frame.id)
      pending.delete(frame.id)
      if (frame.error) request?.reject(new Error(frame.error))
      else request?.resolve(frame.result)
      break
    }
    case 'batch':
      stream?.notify({
        jsonrpc: '2.0',
        method: 'events/batch',
        params: { cursor: frame.cursor, events: frame.events }
      })
      break
    case 'ended':
      stream?.end?.()
      break
    case 'error':
      stream?.error(frame.message)
      break
  }
}
post({ type: 'ready' })
