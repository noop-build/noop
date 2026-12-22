import { randomUUID } from 'node:crypto'
import type {
  DesktopGitStatusSnapshot,
  DesktopWorkspaceFile,
  DesktopWorkspacePreviewStatus,
} from '../shared/desktop-api'

export const DEFAULT_CLOUD_AGENT_MODEL_ID = 'codex/noop/openai/gpt-6-luna'
const ALLOWED_CLOUD_MODEL_IDS = new Set([
  DEFAULT_CLOUD_AGENT_MODEL_ID,
  'openai/gpt-6.2-sol',
  'github-copilot/gpt-6-luna',
])

const PRESENCE_HEARTBEAT_INTERVAL_MS = 4 * 60_000
const MAX_CLOUD_FILES = 2_000
const IGNORED_CLOUD_SEGMENTS = new Set([
  '.git',
  '.next',
  '.turbo',
  'coverage',
  'dist',
  'node_modules',
])

export type DesktopCloudSandboxState =
  | 'absent'
  | 'stopped'
  | 'pending'
  | 'starting'
  | 'ready'
  | 'failed'

export type DesktopCloudProjectSummary = {
  kind: 'cloud'
  projectId: string
  name: string
  title: string | null
  displayName: string
  sandboxId: string | null
  sandboxState: DesktopCloudSandboxState
  port: number | null
  updatedAt: string
  createdAt: string
}

export type DesktopCloudProjectsStatus = {
  available: boolean
  signedIn: boolean
  loading: boolean
  projects: DesktopCloudProjectSummary[]
  activeCloudProjectId: string | null
  sandboxState: DesktopCloudSandboxState
  preview: DesktopWorkspacePreviewStatus
  files: DesktopWorkspaceFile[]
  filesTruncated: boolean
  error: string | null
}

type AgentProtocolEnvelope = {
  jsonrpc: '2.0'
  id?: string | number
  method: string
  params?: unknown
}

export function normalizeCloudModelRefForStart(
  modelRef: string | undefined
): string {
  const trimmed = modelRef?.trim()
  if (trimmed && ALLOWED_CLOUD_MODEL_IDS.has(trimmed)) {
    return trimmed
  }
  return DEFAULT_CLOUD_AGENT_MODEL_ID
}

export function sanitizeCloudAgentProtocolEnvelope(
  envelope: AgentProtocolEnvelope
): AgentProtocolEnvelope {
  if (!isRecord(envelope.params)) return envelope

  if (envelope.method === 'thread/start') {
    const nextParams: Record<string, unknown> = { ...envelope.params }
    delete nextParams.accountRef
    nextParams.modelRef = normalizeCloudModelRefForStart(
      typeof nextParams.modelRef === 'string' ? nextParams.modelRef : undefined
    )
    return { ...envelope, params: nextParams }
  }

  if (envelope.method === 'turn/start') {
    const nextParams: Record<string, unknown> = { ...envelope.params }
    if (isRecord(nextParams.options)) {
      const nextOptions: Record<string, unknown> = { ...nextParams.options }
      if (
        typeof nextOptions.modelRef === 'string' &&
        !ALLOWED_CLOUD_MODEL_IDS.has(nextOptions.modelRef.trim())
      ) {
        delete nextOptions.modelRef
      }
      nextParams.options = nextOptions
    }
    return { ...envelope, params: nextParams }
  }

  return envelope
}

export function buildCloudWorkspaceFileTree(rawPaths: readonly string[]): {
  files: DesktopWorkspaceFile[]
  truncated: boolean
} {
  const directories = new Map<string, DesktopWorkspaceFile>()
  const fileEntries: DesktopWorkspaceFile[] = []
  let truncated = false

  for (const raw of rawPaths) {
    const cleaned = raw.trim().replaceAll('\\', '/').replace(/^\/+|\/+$/g, '')
    if (!cleaned) continue
    const segments = cleaned.split('/').filter(Boolean)
    if (segments.length === 0 || segments.length > 10) continue
    if (segments.some((seg) => IGNORED_CLOUD_SEGMENTS.has(seg))) continue

    for (let idx = 0; idx < segments.length - 1; idx++) {
      const dirPath = segments.slice(0, idx + 1).join('/')
      if (!directories.has(dirPath)) {
        directories.set(dirPath, {
          name: segments[idx]!,
          relativePath: dirPath,
          kind: 'directory',
          depth: idx + 1,
        })
      }
    }

    fileEntries.push({
      name: segments.at(-1)!,
      relativePath: cleaned,
      kind: 'file',
      depth: segments.length,
    })
  }

  const combined = [...directories.values(), ...fileEntries]
  combined.sort((left, right) => {
    const leftParts = left.relativePath.split('/')
    const rightParts = right.relativePath.split('/')
    const minLen = Math.min(leftParts.length, rightParts.length)
    for (let i = 0; i < minLen; i++) {
      if (leftParts[i] === rightParts[i]) continue
      const leftIsDirHere =
        i < leftParts.length - 1 || left.kind === 'directory'
      const rightIsDirHere =
        i < rightParts.length - 1 || right.kind === 'directory'
      if (leftIsDirHere !== rightIsDirHere) {
        return leftIsDirHere ? -1 : 1
      }
      return leftParts[i]!.localeCompare(rightParts[i]!)
    }
    return leftParts.length - rightParts.length
  })

  if (combined.length > MAX_CLOUD_FILES) {
    truncated = true
    return { files: combined.slice(0, MAX_CLOUD_FILES), truncated }
  }
  return { files: combined, truncated }
}

export class DesktopCloudProjectController {
  readonly #productBffUrl: string | null
  readonly #getAccessToken: () => Promise<string | null>
  readonly #isSignedIn: () => boolean
  readonly #fetch: typeof globalThis.fetch
  readonly #listeners = new Set<(status: DesktopCloudProjectsStatus) => void>()

  #projects: DesktopCloudProjectSummary[] = []
  #activeCloudProjectId: string | null = null
  #sandboxState: DesktopCloudSandboxState = 'absent'
  #previewByProject = new Map<string, DesktopWorkspacePreviewStatus>()
  #filesByProject = new Map<
    string,
    { files: DesktopWorkspaceFile[]; truncated: boolean }
  >()
  #loading = false
  #error: string | null = null
  #presenceTimer: NodeJS.Timeout | null = null

  #connectionId = `desktop-cloud-${randomUUID()}`
  #initialization: {
    connectionId: string
    response: Promise<unknown>
  } | null = null

  constructor(options: {
    productBffUrl: string | null
    getAccessToken: () => Promise<string | null>
    isSignedIn: () => boolean
    fetch?: typeof globalThis.fetch
  }) {
    this.#productBffUrl = options.productBffUrl?.replace(/\/+$/, '') ?? null
    this.#getAccessToken = options.getAccessToken
    this.#isSignedIn = options.isSignedIn
    this.#fetch = options.fetch ?? globalThis.fetch
  }

  onChange(listener: (status: DesktopCloudProjectsStatus) => void) {
    this.#listeners.add(listener)
    return () => {
      this.#listeners.delete(listener)
    }
  }

  status(): DesktopCloudProjectsStatus {
    const activeId = this.#activeCloudProjectId
    const activeFiles = activeId ? this.#filesByProject.get(activeId) : null
    const activePreview = activeId
      ? (this.#previewByProject.get(activeId) ?? { status: 'stopped' as const })
      : ({ status: 'stopped' as const } satisfies DesktopWorkspacePreviewStatus)
    const activeProject = activeId
      ? this.#projects.find((item) => item.projectId === activeId)
      : null

    return {
      available: Boolean(this.#productBffUrl),
      signedIn: this.#isSignedIn(),
      loading: this.#loading,
      projects: this.#projects.map((item) => ({ ...item })),
      activeCloudProjectId: activeId,
      sandboxState: activeProject?.sandboxState ?? this.#sandboxState,
      preview: { ...activePreview },
      files: activeFiles ? [...activeFiles.files] : [],
      filesTruncated: activeFiles?.truncated ?? false,
      error: this.#error,
    }
  }

  #publish() {
    const snapshot = this.status()
    for (const listener of this.#listeners) {
      listener(snapshot)
    }
    return snapshot
  }

  async handleAuthStateChanged() {
    if (!this.#isSignedIn()) {
      this.#stopPresenceHeartbeat()
      this.#projects = []
      this.#activeCloudProjectId = null
      this.#sandboxState = 'absent'
      this.#previewByProject.clear()
      this.#filesByProject.clear()
      this.#error = null
      this.resetProtocolConnection()
      this.#publish()
      return
    }
    await this.refresh().catch(() => undefined)
  }

  resetProtocolConnection() {
    this.#connectionId = `desktop-cloud-${randomUUID()}`
    this.#initialization = null
  }

  async availability(): Promise<
    { available: true } | { available: false; message: string }
  > {
    if (!this.#productBffUrl) {
      return {
        available: false,
        message: 'Noop Cloud is not configured in this build.',
      }
    }
    const token = await this.#getAccessToken()
    if (!token) {
      return {
        available: false,
        message: 'Sign in to your Noop account to use Cloud Sandbox projects.',
      }
    }
    return { available: true }
  }

  async restartProtocol() {
    this.resetProtocolConnection()
    await this.pingPresence().catch(() => undefined)
    return await this.availability()
  }

  async refresh(): Promise<DesktopCloudProjectsStatus> {
    if (!this.#productBffUrl || !this.#isSignedIn()) {
      return this.#publish()
    }
    const token = await this.#getAccessToken()
    if (!token) return this.#publish()

    this.#loading = true
    this.#error = null
    this.#publish()

    try {
      const [sessionsRes, sandboxRes] = await Promise.all([
        this.#authorizedFetch('/api/dashboard/sessions', token, {
          method: 'GET',
        }),
        this.#authorizedFetch('/api/user/sandbox', token, {
          method: 'GET',
        }).catch(() => null),
      ])

      if (!sessionsRes.ok) {
        throw new Error(
          `Failed to load Cloud projects (HTTP ${sessionsRes.status}).`
        )
      }
      const sessionsJson = (await sessionsRes.json()) as {
        projects?: Array<{
          id?: unknown
          title?: unknown
          name?: unknown
          updatedAt?: unknown
          createdAt?: unknown
          sandboxId?: unknown
          port?: unknown
        }>
      }

      let userSandboxState: DesktopCloudSandboxState = 'stopped'
      if (sandboxRes?.ok) {
        const sbPayload = (await sandboxRes.json().catch(() => null)) as {
          actualState?: unknown
          desiredState?: unknown
        } | null
        userSandboxState = mapSandboxState(
          sbPayload?.actualState,
          sbPayload?.desiredState
        )
      }
      this.#sandboxState = userSandboxState

      const parsedProjects: DesktopCloudProjectSummary[] = []
      for (const raw of sessionsJson.projects ?? []) {
        if (typeof raw?.id !== 'string' || !raw.id.trim()) continue
        const title =
          typeof raw.title === 'string' && raw.title.trim()
            ? raw.title.trim()
            : null
        const name =
          typeof raw.name === 'string' && raw.name.trim()
            ? raw.name.trim()
            : raw.id.slice(0, 8)
        parsedProjects.push({
          kind: 'cloud',
          projectId: raw.id,
          name,
          title,
          displayName: title ?? name,
          sandboxId: typeof raw.sandboxId === 'string' ? raw.sandboxId : null,
          sandboxState: raw.sandboxId ? userSandboxState : 'stopped',
          port: typeof raw.port === 'number' ? raw.port : null,
          updatedAt:
            typeof raw.updatedAt === 'string'
              ? raw.updatedAt
              : new Date().toISOString(),
          createdAt:
            typeof raw.createdAt === 'string'
              ? raw.createdAt
              : new Date().toISOString(),
        })
      }

      this.#projects = parsedProjects
      if (
        this.#activeCloudProjectId &&
        !this.#projects.some((p) => p.projectId === this.#activeCloudProjectId)
      ) {
        this.#activeCloudProjectId = null
        this.#stopPresenceHeartbeat()
      }

      if (this.#activeCloudProjectId) {
        await this.#refreshActiveCloudProjectDetails(
          this.#activeCloudProjectId,
          token
        ).catch(() => undefined)
      }
    } catch (error) {
      this.#error =
        error instanceof Error
          ? error.message
          : 'Unable to load Cloud Sandbox projects.'
    } finally {
      this.#loading = false
    }

    return this.#publish()
  }

  async createProject(input?: {
    title?: string
  }): Promise<DesktopCloudProjectsStatus> {
    const { baseUrl, token } = await this.#requireCloudAuth()
    void baseUrl
    this.#loading = true
    this.#error = null
    this.#publish()

    try {
      const res = await this.#authorizedFetch(
        '/api/actions/project/create-empty',
        token,
        {
          method: 'POST',
          headers: { 'content-type': 'application/json' },
          body: JSON.stringify({}),
        }
      )
      const payload = (await res.json().catch(() => null)) as {
        success?: unknown
        message?: unknown
        data?: { id?: unknown }
      } | null

      if (!res.ok || payload?.success !== true || typeof payload.data?.id !== 'string') {
        throw new Error(
          typeof payload?.message === 'string'
            ? payload.message
            : `Failed to create Cloud project (HTTP ${res.status}).`
        )
      }

      const createdId = payload.data.id
      if (input?.title?.trim()) {
        await this.#authorizedFetch(
          `/api/project/${encodeURIComponent(createdId)}/title`,
          token,
          {
            method: 'PATCH',
            headers: { 'content-type': 'application/json' },
            body: JSON.stringify({ title: input.title.trim() }),
          }
        ).catch(() => undefined)
      }

      this.#activeCloudProjectId = createdId
      this.#startPresenceHeartbeat()
      await this.pingPresence().catch(() => undefined)
      await this.refresh()
      return this.status()
    } catch (error) {
      this.#loading = false
      this.#error =
        error instanceof Error
          ? error.message
          : 'Failed to create Cloud project.'
      this.#publish()
      throw error
    }
  }

  async deleteProject(projectId: string): Promise<DesktopCloudProjectsStatus> {
    const { token } = await this.#requireCloudAuth()
    const res = await this.#authorizedFetch(
      '/api/actions/project/delete',
      token,
      {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ projectId }),
      }
    )
    if (!res.ok) {
      const payload = (await res.json().catch(() => null)) as {
        message?: unknown
      } | null
      throw new Error(
        typeof payload?.message === 'string'
          ? payload.message
          : `Failed to delete Cloud project (HTTP ${res.status}).`
      )
    }
    this.#projects = this.#projects.filter((p) => p.projectId !== projectId)
    this.#filesByProject.delete(projectId)
    this.#previewByProject.delete(projectId)
    if (this.#activeCloudProjectId === projectId) {
      this.#activeCloudProjectId = null
      this.#stopPresenceHeartbeat()
    }
    return this.#publish()
  }

  async selectProject(
    projectId: string | null
  ): Promise<DesktopCloudProjectsStatus> {
    if (!projectId) {
      this.#activeCloudProjectId = null
      this.#stopPresenceHeartbeat()
      return this.#publish()
    }
    const existing = this.#projects.find((p) => p.projectId === projectId)
    if (!existing) {
      await this.refresh()
    }
    if (!this.#projects.some((p) => p.projectId === projectId)) {
      throw new Error('Cloud project not found.')
    }
    this.#activeCloudProjectId = projectId
    this.#error = null
    this.#startPresenceHeartbeat()
    this.#publish()

    const token = await this.#getAccessToken()
    if (token) {
      void this.pingPresence()
        .then(() => this.#refreshActiveCloudProjectDetails(projectId, token))
        .then(() => this.#publish())
        .catch(() => undefined)
    }
    return this.status()
  }

  async pingPresence() {
    const token = await this.#getAccessToken()
    if (!this.#productBffUrl || !token) return
    const res = await this.#authorizedFetch(
      '/api/user/sandbox/presence',
      token,
      {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ leaseKey: 'desktop-cloud' }),
      }
    )
    if (!res.ok) return
    const data = (await res.json().catch(() => null)) as {
      sandbox?: { id?: unknown; disposition?: unknown } | null
    } | null
    if (data?.sandbox) {
      this.#sandboxState = 'ready'
      this.#publish()
    }
  }

  async startPreview(projectId?: string): Promise<DesktopCloudProjectsStatus> {
    const targetId = projectId ?? this.#activeCloudProjectId
    if (!targetId) throw new Error('No active Cloud project selected.')
    const { token } = await this.#requireCloudAuth()

    this.#previewByProject.set(targetId, { status: 'starting' })
    this.#publish()

    try {
      await this.pingPresence().catch(() => undefined)
      const res = await this.#authorizedFetch(
        `/api/sandbox/preview?projectId=${encodeURIComponent(targetId)}`,
        token,
        { method: 'GET' }
      )
      const payload = (await res.json().catch(() => null)) as {
        url?: unknown
        port?: unknown
        error?: unknown
      } | null
      if (!res.ok || typeof payload?.url !== 'string') {
        const message =
          typeof payload?.error === 'string'
            ? payload.error
            : res.status === 503
              ? 'Cloud sandbox is still waking up. Try again in a few seconds.'
              : `Cloud preview returned HTTP ${res.status}.`
        this.#previewByProject.set(targetId, {
          status: 'failed',
          error: message,
        })
        return this.#publish()
      }
      this.#previewByProject.set(targetId, {
        status: 'running',
        url: payload.url,
        ...(typeof payload.port === 'number' ? { port: payload.port } : {}),
      })
      return this.#publish()
    } catch (error) {
      this.#previewByProject.set(targetId, {
        status: 'failed',
        error:
          error instanceof Error
            ? error.message
            : 'Cloud preview could not be started.',
      })
      return this.#publish()
    }
  }

  stopPreview(projectId?: string): DesktopCloudProjectsStatus {
    const targetId = projectId ?? this.#activeCloudProjectId
    if (targetId) {
      this.#previewByProject.set(targetId, { status: 'stopped' })
    }
    return this.#publish()
  }

  async gitStatus(projectId?: string): Promise<DesktopGitStatusSnapshot> {
    const targetId = projectId ?? this.#activeCloudProjectId
    if (!targetId) {
      return {
        workspaceRoot: 'cloud://none',
        isGitRepo: false,
        branch: null,
        ahead: 0,
        behind: 0,
        dirtyCount: 0,
        changes: [],
      }
    }
    const token = await this.#getAccessToken()
    if (!this.#productBffUrl || !token) {
      return {
        workspaceRoot: `cloud://${targetId}`,
        isGitRepo: false,
        branch: 'cloud-sandbox',
        ahead: 0,
        behind: 0,
        dirtyCount: 0,
        changes: [],
      }
    }
    const res = await this.#authorizedFetch(
      '/api/actions/sandbox/is-clean',
      token,
      {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ projectId: targetId }),
      }
    ).catch(() => null)
    const payload = res?.ok
      ? ((await res.json().catch(() => null)) as {
          data?: { isClean?: unknown }
        } | null)
      : null
    const isClean = payload?.data?.isClean !== false
    return {
      workspaceRoot: `cloud://${targetId}`,
      isGitRepo: Boolean(res?.ok),
      branch: 'cloud-sandbox',
      ahead: 0,
      behind: 0,
      dirtyCount: isClean ? 0 : 1,
      changes: [],
    }
  }

  async sendAgentProtocolEnvelope(envelope: AgentProtocolEnvelope) {
    if (envelope.method === 'initialized') return null
    if (envelope.method === 'initialize') {
      return await this.#ensureProtocolInitialized(envelope)
    }
    await this.#ensureProtocolInitialized({
      jsonrpc: '2.0',
      id: `cloud-init-${randomUUID()}`,
      method: 'initialize',
      params: {
        protocolVersion: '1',
        clientInfo: {
          name: 'noop_desktop',
          title: 'Noop Desktop Cloud',
          version: '0.1.0',
        },
      },
    })
    return await this.#postCloudAgentProtocolEnvelope(
      sanitizeCloudAgentProtocolEnvelope(envelope)
    )
  }

  async pumpAgentProtocolEvents(input: {
    threadId: string
    cursor?: string
    signal: AbortSignal
    onNotification: (notification: unknown) => void
  }) {
    await this.#ensureProtocolInitialized({
      jsonrpc: '2.0',
      id: `cloud-init-${randomUUID()}`,
      method: 'initialize',
      params: {
        protocolVersion: '1',
        clientInfo: {
          name: 'noop_desktop',
          title: 'Noop Desktop Cloud',
          version: '0.1.0',
        },
      },
    })

    let cursor = input.cursor
    while (!input.signal.aborted) {
      const { baseUrl, token } = await this.#requireCloudAuth()
      const requestCursor = cursor
      const query = new URLSearchParams({ threadId: input.threadId })
      if (cursor) query.set('cursor', cursor)

      let response: Response
      try {
        response = await this.#fetch(
          `${baseUrl}/api/agent-protocol/events?${query.toString()}`,
          {
            method: 'GET',
            headers: {
              accept: 'text/event-stream',
              authorization: `Bearer ${token}`,
              'x-noop-agent-connection': this.#connectionId,
            },
            signal: input.signal,
          }
        )
      } catch (error) {
        if (input.signal.aborted) return
        throw error
      }

      if (!response.ok || !response.body) {
        throw new Error(
          `Cloud Agent Protocol event stream returned HTTP ${response.status}.`
        )
      }

      const reader = response.body.getReader()
      const decoder = new TextDecoder()
      let buffered = ''
      try {
        while (true) {
          const chunk = await reader.read()
          if (chunk.done) break
          buffered += decoder.decode(chunk.value, { stream: true })
          while (true) {
            const boundary = buffered.indexOf('\n\n')
            if (boundary < 0) break
            const frame = buffered.slice(0, boundary)
            buffered = buffered.slice(boundary + 2)
            const dataLines = frame
              .split('\n')
              .filter((line) => line.startsWith('data:'))
              .map((line) => line.slice(5).trim())
            if (dataLines.length === 0) continue
            const notification = JSON.parse(dataLines.join('\n')) as unknown
            const nextCursor = extractNotificationCursor(notification)
            if (nextCursor) cursor = nextCursor
            input.onNotification(notification)
          }
        }
      } catch (error) {
        if (input.signal.aborted) return
        throw error
      }
      if (cursor === requestCursor) return
    }
  }

  dispose() {
    this.#stopPresenceHeartbeat()
    this.#listeners.clear()
  }

  async #ensureProtocolInitialized(envelope: AgentProtocolEnvelope) {
    const connectionId = this.#connectionId
    if (this.#initialization?.connectionId === connectionId) {
      const cached = await this.#initialization.response
      return isRecord(cached) && envelope.id !== undefined
        ? { ...cached, id: envelope.id }
        : cached
    }

    const response = (async () => {
      const payload = await this.#postCloudAgentProtocolEnvelope(envelope)
      if (isRecord(payload) && 'error' in payload) return payload
      await this.#postCloudAgentProtocolEnvelope({
        jsonrpc: '2.0',
        method: 'initialized',
      })
      return payload
    })()

    const currentInit = { connectionId, response }
    this.#initialization = currentInit
    const clear = () => {
      if (this.#initialization === currentInit) {
        this.#initialization = null
      }
    }

    const payload = await response.catch((err: unknown) => {
      clear()
      throw err
    })
    if (isRecord(payload) && 'error' in payload) clear()
    return payload
  }

  async #postCloudAgentProtocolEnvelope(envelope: AgentProtocolEnvelope) {
    const { baseUrl, token } = await this.#requireCloudAuth()
    const res = await this.#fetch(`${baseUrl}/api/agent-protocol`, {
      method: 'POST',
      headers: {
        accept: 'application/json',
        authorization: `Bearer ${token}`,
        'content-type': 'application/json',
        'x-noop-agent-connection': this.#connectionId,
      },
      body: JSON.stringify(envelope),
    })
    if (res.status === 204) return null
    if (res.status === 401) {
      throw new Error('Your Noop Cloud session expired. Please sign in again.')
    }
    if (!res.ok) {
      throw new Error(`Cloud Agent Protocol returned HTTP ${res.status}.`)
    }
    return await res.json()
  }

  async #refreshActiveCloudProjectDetails(projectId: string, token: string) {
    const [statusRes, filesRes] = await Promise.all([
      this.#authorizedFetch(
        `/api/project/${encodeURIComponent(projectId)}/sandbox/status`,
        token,
        { method: 'GET' }
      ).catch(() => null),
      this.#authorizedFetch(
        `/api/sandbox/files?projectId=${encodeURIComponent(projectId)}`,
        token,
        { method: 'GET' }
      ).catch(() => null),
    ])

    if (statusRes?.ok) {
      const statusPayload = (await statusRes.json().catch(() => null)) as {
        sandbox?: { status?: unknown; sandboxId?: unknown }
      } | null
      const mapped = mapProjectSandboxStatus(statusPayload?.sandbox?.status)
      this.#sandboxState = mapped
      this.#projects = this.#projects.map((p) =>
        p.projectId === projectId
          ? {
              ...p,
              sandboxState: mapped,
              sandboxId:
                typeof statusPayload?.sandbox?.sandboxId === 'string'
                  ? statusPayload.sandbox.sandboxId
                  : p.sandboxId,
            }
          : p
      )
    }

    if (filesRes?.ok) {
      const filesPayload = (await filesRes.json().catch(() => null)) as {
        files?: unknown
      } | null
      if (Array.isArray(filesPayload?.files)) {
        const rawList = filesPayload.files.filter(
          (item): item is string => typeof item === 'string'
        )
        this.#filesByProject.set(projectId, buildCloudWorkspaceFileTree(rawList))
      }
    }
  }

  #startPresenceHeartbeat() {
    if (this.#presenceTimer) return
    this.#presenceTimer = setInterval(() => {
      if (!this.#activeCloudProjectId || !this.#isSignedIn()) {
        this.#stopPresenceHeartbeat()
        return
      }
      void this.pingPresence().catch(() => undefined)
    }, PRESENCE_HEARTBEAT_INTERVAL_MS)
    this.#presenceTimer.unref()
  }

  #stopPresenceHeartbeat() {
    if (!this.#presenceTimer) return
    clearInterval(this.#presenceTimer)
    this.#presenceTimer = null
  }

  async #requireCloudAuth() {
    if (!this.#productBffUrl) {
      throw new Error('Noop Cloud is not configured in this build.')
    }
    const token = await this.#getAccessToken()
    if (!token) {
      throw new Error(
        'Sign in to your Noop account to use Cloud Sandbox projects.'
      )
    }
    return { baseUrl: this.#productBffUrl, token }
  }

  #authorizedFetch(
    pathname: string,
    token: string,
    init: RequestInit
  ): Promise<Response> {
    const headers = new Headers(init.headers)
    headers.set('authorization', `Bearer ${token}`)
    if (!headers.has('accept')) {
      headers.set('accept', 'application/json')
    }
    return this.#fetch(`${this.#productBffUrl}${pathname}`, {
      ...init,
      headers,
      signal: init.signal ?? AbortSignal.timeout(20_000),
    })
  }
}

function mapSandboxState(
  actualState: unknown,
  desiredState: unknown
): DesktopCloudSandboxState {
  if (actualState === 'up' || actualState === 'running' || actualState === 'ready') {
    return 'ready'
  }
  if (actualState === 'starting' || actualState === 'provisioning') {
    return 'starting'
  }
  if (actualState === 'pending') return 'pending'
  if (actualState === 'failed' || actualState === 'error') return 'failed'
  if (desiredState === 'running') return 'starting'
  if (actualState === 'absent') return 'absent'
  return 'stopped'
}

function mapProjectSandboxStatus(status: unknown): DesktopCloudSandboxState {
  if (status === 'ready') return 'ready'
  if (status === 'starting') return 'starting'
  if (status === 'pending') return 'pending'
  if (status === 'failed') return 'failed'
  return 'stopped'
}

function extractNotificationCursor(notification: unknown) {
  if (
    !isRecord(notification) ||
    !isRecord(notification.params) ||
    typeof notification.params.cursor !== 'string'
  ) {
    return null
  }
  return notification.params.cursor
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}
