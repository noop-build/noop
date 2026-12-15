import type {
  EventsSubscribeRequest,
  GeneratedAgentProtocolClient,
  GeneratedClientNotification,
  GeneratedClientRequest,
  GeneratedClientRequestMethod,
  GeneratedClientRequestParams,
  GeneratedClientRequestResult,
  GeneratedServerNotification,
} from '@noop-build/agent-protocol/generated'
import type {
  AgentProtocolNotification,
  AgentProtocolResponse,
} from '@noop-build/agent-protocol/envelope'

export class UnifiedAgentProtocolError extends Error {
  readonly code: number
  readonly reason: string

  constructor(code: number, reason: string, message: string) {
    super(message)
    this.name = 'UnifiedAgentProtocolError'
    this.code = code
    this.reason = reason
  }
}

/**
 * Pluggable transport interface shared by:
 * - Desktop (`window.noopDesktop.agentProtocol` over Electron IPC)
 * - Web / Cloud (`createHttpSseAgentTransport` talking to a cloud Sandbox / BFF over HTTP + SSE/WebSocket)
 */
export type UnifiedAgentTransport = {
  checkAvailability?: () => Promise<
    { available: true } | { available: false; message: string }
  >
  restart?: () => Promise<
    { available: true } | { available: false; message: string }
  >
  send(
    payload: GeneratedClientRequest | GeneratedClientNotification
  ): Promise<AgentProtocolResponse | null | void>
  subscribe(
    params: EventsSubscribeRequest,
    onNotification: (notification: GeneratedServerNotification) => void,
    onError: (message: string) => void,
    /** The stream ended without an error (runtime restarted); resubscribe from the last cursor. */
    onEnded?: () => void
  ): () => void
}

export type UnifiedAgentProtocolClient = Omit<
  GeneratedAgentProtocolClient,
  'subscribe'
> & {
  subscribe(
    params: EventsSubscribeRequest,
    listener: (notification: GeneratedServerNotification) => void,
    onError?: (error: Error) => void,
    onEnded?: () => void
  ): () => void
  reset(): void
  restartRuntime?: () => Promise<
    { available: true } | { available: false; message: string }
  >
}

export function createUnifiedAgentProtocolClient(input: {
  transport: UnifiedAgentTransport
  clientInfo?: {
    name: string
    title: string
    version: string
  }
}): UnifiedAgentProtocolClient {
  const { transport } = input
  const clientInfo = input.clientInfo ?? {
    name: 'noop_unified_chat',
    title: 'Noop Unified Chat',
    version: '0.1.0',
  }
  let nextRequestId = 1
  let initialization:
    | Promise<GeneratedClientRequestResult<'initialize'>>
    | null = null

  const sendRequest = async <Method extends GeneratedClientRequestMethod>(
    method: Method,
    params: GeneratedClientRequestParams<Method>
  ): Promise<GeneratedClientRequestResult<Method>> => {
    const response = await transport.send({
      jsonrpc: '2.0',
      id: nextRequestId++,
      method,
      params,
    } as GeneratedClientRequest)
    if (!response) {
      throw new Error(`Agent Protocol ${method} returned no response.`)
    }
    if (response.error) {
      throw new UnifiedAgentProtocolError(
        response.error.code,
        response.error.data.reason,
        response.error.message
      )
    }
    return response.result as GeneratedClientRequestResult<Method>
  }

  const initialize = () => {
    initialization ??= (async () => {
      if (transport.checkAvailability) {
        const availability = await transport.checkAvailability()
        if (!availability.available) {
          throw new Error(availability.message)
        }
      }
      const result = await sendRequest('initialize', {
        protocolVersion: '1',
        clientInfo,
        capabilities: {
          methods: [
            'approval/respond',
            'user-input/respond',
            'turn/interrupt',
            'thread/fork',
            'thread/close',
            'review/start',
          ],
          eventSchemaVersions: ['1'],
          inputPartKinds: [
            'text',
            'image',
            'audio',
            'file',
            'skill',
            'mention',
            'context',
          ],
          notificationMethods: ['events/batch', 'events/checkpoint'],
          experimentalCapabilities: [],
        },
      })
      await transport.send({
        jsonrpc: '2.0',
        method: 'initialized',
      })
      return result
    })()
    return initialization
  }

  return {
    reset() {
      initialization = null
    },
    ...(transport.restart ? { restartRuntime: transport.restart } : {}),
    async request(method, params) {
      if (method === 'initialize') {
        return (await initialize()) as GeneratedClientRequestResult<
          typeof method
        >
      }
      await initialize()
      return sendRequest(method, params)
    },
    async notify(method, ...args) {
      if (method === 'initialized') {
        await initialize()
        return
      }
      await initialize()
      const notification: AgentProtocolNotification =
        args.length === 0
          ? { jsonrpc: '2.0', method }
          : { jsonrpc: '2.0', method, params: args[0] }
      await transport.send(notification as GeneratedClientNotification)
    },
    subscribe(params, listener, onError, onEnded) {
      let active = true
      let unsubscribe: (() => void) | undefined
      void initialize()
        .then(() => {
          if (!active) return
          unsubscribe = transport.subscribe(
            params,
            listener,
            (message) => onError?.(new Error(message)),
            onEnded
          )
        })
        .catch((error) => {
          if (active) {
            onError?.(
              error instanceof Error ? error : new Error(String(error))
            )
          }
        })
      return () => {
        active = false
        unsubscribe?.()
      }
    },
  }
}

/**
 * Ready-to-use Cloud / Web Sandbox transport over standard `fetch` + Server-Sent Events (`EventSource` / streaming fetch).
 * Allows `packages/web-client` to mount `<ConversationWorkspace />` and `useUnifiedAgentChat()` directly against a cloud sandbox!
 */
export function createHttpSseAgentTransport(options: {
  /** Base origin or proxy path (e.g. `https://api.noop.build/sandboxes/sbx_123` or `http://127.0.0.1:4302`). */
  endpointUrl: string
  /** Optional bearer token or dynamic token getter for authenticated cloud sandboxes. */
  getAuthHeaders?: () =>
    | Record<string, string>
    | Promise<Record<string, string>>
  connectionId?: string
}): UnifiedAgentTransport {
  const baseUrl = options.endpointUrl.replace(/\/+$/, '')
  const connectionId =
    options.connectionId ??
    (typeof crypto !== 'undefined' && 'randomUUID' in crypto
      ? `web-${crypto.randomUUID()}`
      : `web-${Date.now()}`)

  const resolveHeaders = async (): Promise<Record<string, string>> => {
    const auth = (await options.getAuthHeaders?.()) ?? {}
    return {
      'content-type': 'application/json',
      'x-noop-agent-connection': connectionId,
      ...auth,
    }
  }

  return {
    async send(payload) {
      const res = await fetch(`${baseUrl}/agent-protocol`, {
        method: 'POST',
        headers: await resolveHeaders(),
        body: JSON.stringify(payload),
      })
      if (res.status === 204) return
      if (!res.ok) {
        throw new Error(`Cloud Agent Protocol HTTP ${res.status}`)
      }
      return (await res.json()) as AgentProtocolResponse
    },
    subscribe(params, onNotification, onError) {
      const controller = new AbortController()
      void (async () => {
        try {
          const query = new URLSearchParams()
          if (params.threadId) query.set('threadId', params.threadId)
          if (params.cursor) query.set('cursor', params.cursor)
          const headers = await resolveHeaders()
          const res = await fetch(
            `${baseUrl}/agent-protocol/events?${query.toString()}`,
            {
              method: 'GET',
              headers: {
                ...headers,
                accept: 'text/event-stream',
              },
              signal: controller.signal,
            }
          )
          if (!res.ok || !res.body) {
            throw new Error(
              `Event stream failed with HTTP ${res.status}`
            )
          }
          const reader = res.body
            .pipeThrough(new TextDecoderStream())
            .getReader()
          let buffer = ''
          while (true) {
            const { done, value } = await reader.read()
            if (done) break
            buffer += value
            let boundary = buffer.indexOf('\n\n')
            while (boundary !== -1) {
              const rawEvent = buffer.slice(0, boundary)
              buffer = buffer.slice(boundary + 2)
              const dataLines = rawEvent
                .split('\n')
                .filter((line) => line.startsWith('data:'))
                .map((line) => line.slice(5).trim())
              if (dataLines.length > 0) {
                const json = JSON.parse(
                  dataLines.join('\n')
                ) as GeneratedServerNotification
                onNotification(json)
              }
              boundary = buffer.indexOf('\n\n')
            }
          }
        } catch (err) {
          if (controller.signal.aborted) return
          onError(err instanceof Error ? err.message : String(err))
        }
      })()

      return () => {
        controller.abort()
      }
    },
  }
}
