import {
  useCallback,
  useEffect,
  useMemo,
  useRef,
  useState,
} from 'react'
import {
  defaultLunaCodexModel,
  filterLunaOrBelowCodexModels,
  isBlockedModel,
  resolveAccountModelRef,
  type HarnessModelChoice,
} from '../catalog'
import { skillPromptInstruction } from '@noop-build/agent-runtime-contracts'
import { composerPromptParts, type ComposerAttachment, type ComposerSkill } from '../composer-model'
import { classifyNotice } from '../notice-model'
import { threadBelongsToProject } from '../thread-ownership'
import type { UnifiedAgentProtocolClient } from '../transport'
import type {
  AgentApproval,
  AgentItem,
  AgentProtocolEvent,
  AgentThread,
  AgentToolCall,
  AgentTurn,
  AgentUsage,
  AgentUserInput,
  AgentWarning,
  UnifiedClaudeAccountSummary,
  UnifiedCodexAccountSummary,
} from '../types'

export type UnifiedWorkspacePhase = 'loading' | 'ready' | 'failed'
export type UnifiedChatOperation =
  | 'creating'
  | 'sending'
  | 'interrupting'
  | 'forking'
  | 'closing'
  | 'reviewing'
  | 'responding'
  | null

export type UseUnifiedAgentChatOptions = {
  client: UnifiedAgentProtocolClient
  projectId: string | null
  modelsByAgent: Partial<Record<string, string>>
  accountRef: string | null
  codexAccounts?: readonly UnifiedCodexAccountSummary[]
  claudeAccounts?: readonly UnifiedClaudeAccountSummary[]
  /** Per-agent CLI model lists (opencode, grok, cursor, pi); rows carry the CLI's default marker. */
  agentModels?: Partial<Record<string, readonly HarnessModelChoice[]>>
  testModelCap?: 'luna' | null
  skills?: readonly ComposerSkill[]
  /** A host that owns navigation opens just this thread, without listing the project. */
  singleThreadId?: string
  storageKey?: string
  /**
   * Threads the app lists under a project other than their own projectId, by
   * threadId (a legacy `cwd:` chat opened from a bot's project). They count as
   * that project's threads: selectable, sendable, never bounced away.
   */
  threadProjectIds?: Readonly<Record<string, string>>
}

const DEFAULT_SELECTED_THREAD_KEY = 'noop.unified.selected-thread.v1'
const THREAD_READ_CONCURRENCY = 8

function safeGetStorage(key: string): string | null {
  try {
    return typeof localStorage !== 'undefined'
      ? localStorage.getItem(key)
      : null
  } catch {
    return null
  }
}

function safeSetStorage(key: string, value: string | null) {
  try {
    if (typeof localStorage === 'undefined') return
    if (value === null) localStorage.removeItem(key)
    else localStorage.setItem(key, value)
  } catch {
    // ignore storage errors in restricted webviews
  }
}

export function useUnifiedAgentChat({
  client,
  projectId,
  modelsByAgent,
  accountRef,
  codexAccounts = [],
  claudeAccounts = [],
  agentModels,
  testModelCap = null,
  skills,
  singleThreadId,
  storageKey = DEFAULT_SELECTED_THREAD_KEY,
  threadProjectIds,
}: UseUnifiedAgentChatOptions) {
  const [phase, setPhase] = useState<UnifiedWorkspacePhase>('loading')
  const [threads, setThreads] = useState<AgentThread[]>([])
  const [selectedThreadId, setSelectedThreadId] = useState<string | null>(() =>
    singleThreadId ?? safeGetStorage(storageKey)
  )
  const selectedThreadIdRef = useRef(selectedThreadId)
  const pinnedSelectionRef = useRef<{ threadId: string; until: number } | null>(
    null
  )
  const [selectedThread, setSelectedThread] = useState<AgentThread | null>(null)

  const rawCodexModels = useMemo(
    () =>
      (
        codexAccounts.find(
          (account) =>
            account.accountRef === (selectedThread?.accountRef ?? accountRef)
        )?.models ?? []
      ).filter((model) => !isBlockedModel(model.id)),
    [codexAccounts, selectedThread?.accountRef, accountRef]
  )

  const codexModels = useMemo(
    () =>
      testModelCap === 'luna'
        ? filterLunaOrBelowCodexModels(rawCodexModels)
        : [...rawCodexModels],
    [rawCodexModels, testModelCap]
  )

  const [threadModelPicks, setThreadModelPicks] = useState<Record<string, string>>({})
  const savedModel = selectedThread?.modelRef ?? selectedThread?.settings?.modelRef
  const savedCodexModel = codexModels.find(m => m.id === savedModel || m.model === savedModel?.replace(/^codex\/openai\//, ''))
  const codexModelId = (selectedThreadId && threadModelPicks[selectedThreadId]) ||
    savedCodexModel?.id || modelsByAgent.codex || null
  const selectThreadModel = (modelId: string) => {
    if (selectedThreadId) setThreadModelPicks(prev => ({ ...prev, [selectedThreadId]: modelId }))
  }
  const selectedCodexModel =
    codexModels.find((model) => model.id === codexModelId) ??
    (testModelCap === 'luna'
      ? defaultLunaCodexModel(codexModels)
      : (codexModels.find((model) => model.isDefault) ?? codexModels[0]))

  const claudeModelsFor = useCallback(
    (targetAccountRef: string | null | undefined) =>
      claudeAccounts.find(
        (account) => `claude:${account.accountRef}` === targetAccountRef
      )?.models ?? [],
    [claudeAccounts]
  )

  const resolveModelRefForAccount = useCallback(
    (targetAccountRef: string | null | undefined): string | null => {
      const targetCodexRaw =
        codexAccounts.find((a) => a.accountRef === targetAccountRef)?.models ??
        rawCodexModels
      return resolveAccountModelRef(targetAccountRef, { ...modelsByAgent, codex: codexModelId ?? undefined }, {
        codexModels: targetCodexRaw,
        claudeModels: claudeModelsFor(targetAccountRef),
        agentModels,
        testModelCap,
      })
    },
    [agentModels, claudeModelsFor, codexAccounts, codexModelId, modelsByAgent, rawCodexModels, testModelCap]
  )

  const effectiveAccountRef = selectedThread?.accountRef ?? accountRef
  const modelRef = resolveModelRefForAccount(effectiveAccountRef)
  const claudeModels = useMemo(
    () => claudeModelsFor(effectiveAccountRef),
    [claudeModelsFor, effectiveAccountRef]
  )
  const [approvals, setApprovals] = useState<Record<string, AgentApproval>>({})
  const [userInputs, setUserInputs] = useState<Record<string, AgentUserInput>>(
    {}
  )
  const [usageByThread, setUsageByThread] = useState<
    Record<string, AgentUsage>
  >({})
  const usage = selectedThreadId
    ? (usageByThread[selectedThreadId] ?? null)
    : null
  const [warnings, setWarnings] = useState<
    Array<AgentWarning & { threadId: string }>
  >([])
  const cursorRef = useRef<string | undefined>(undefined)
  const [operation, setOperation] = useState<UnifiedChatOperation>(null)
  const [error, setError] = useState<string | null>(null)
  // The selected thread's live event stream failed for good. Cleared when a
  // new subscription starts (thread switch or runtime re-subscribe).
  const [streamDisconnected, setStreamDisconnected] = useState(false)
  // Bumped when the runtime ends the stream (restart) so the effect below
  // resubscribes from cursorRef.
  const [streamEpoch, setStreamEpoch] = useState(0)

  const initializeClient = useCallback(async () => {
    await client.request('initialize', {
      protocolVersion: '1',
      clientInfo: {
        name: 'noop_unified_chat',
        title: 'Noop Unified Chat',
        version: '0.1.0',
      },
    })
  }, [client])

  const readThread = useCallback(
    async (threadId: string) => {
      const response = await client.request('thread/read', { threadId })
      setThreads((current) => upsertThread(current, response.thread))
      if (threadId === selectedThreadIdRef.current) {
        setSelectedThread(response.thread)
      }
      return response.thread
    },
    [client]
  )

  const applyEvents = useCallback((events: AgentProtocolEvent[]) => {
    if (events.length === 0) return
    setThreads((current) => events.reduce(applyResourceEventToThreads, current))
    setSelectedThread((current) =>
      events.reduce(applyResourceEventToThread, current)
    )
    setApprovals((current) => {
      const next = { ...current }
      for (const envelope of events) {
        if (envelope.event.type === 'approval.changed') {
          next[envelope.event.approval.approvalId] = envelope.event.approval
        }
      }
      return next
    })
    setUserInputs((current) => {
      const next = { ...current }
      for (const envelope of events) {
        if (envelope.event.type === 'userInput.changed') {
          next[envelope.event.request.inputRequestId] = envelope.event.request
        }
      }
      return next
    })
    for (const envelope of events) {
      if (envelope.event.type === 'usage.updated') {
        const incoming = envelope.event.usage
        setUsageByThread((current) => {
          const prev = current[envelope.threadId]
          return {
            ...current,
            [envelope.threadId]: {
              ...incoming,
              ...(incoming.modelContextWindow
                ? { modelContextWindow: incoming.modelContextWindow }
                : prev?.modelContextWindow
                  ? { modelContextWindow: prev.modelContextWindow }
                  : {}),
              ...(incoming.modelRef
                ? { modelRef: incoming.modelRef }
                : prev?.modelRef
                  ? { modelRef: prev.modelRef }
                  : {}),
            },
          }
        })
      }
      if (envelope.event.type === 'warning.raised') {
        const warning = envelope.event.warning
        setWarnings((current) =>
          [...current, { ...warning, threadId: envelope.threadId }].slice(-20)
        )
      }
    }
  }, [])

  const hydrateThread = useCallback(
    async (threadId: string) => {
      // thread/read already includes every turn and item. Only the side events
      // are needed here; replaying old turn snapshots can restore a stale turn.
      const events = await client.request('events/read', { threadId, metadataOnly: true })
      const thread = await readThread(threadId)
      if (selectedThreadIdRef.current === threadId) {
        applyEvents(events.events)
        cursorRef.current = events.cursor
      }
      return thread
    },
    [applyEvents, client, readThread]
  )

  const reloadThreads = useCallback(async () => {
    const listed = await client.request('thread/list', {})
    // The app-server handles requests one at a time behind a bounded queue
    // shared by every client, so a home with many threads must not send all
    // its reads at once. A few in flight keep the queue busy without filling it.
    const loaded: AgentThread[] = new Array(listed.threads.length)
    let next = 0
    const readNext = async () => {
      while (next < listed.threads.length) {
        const index = next++
        const { thread } = await client.request('thread/read', {
          threadId: listed.threads[index].threadId,
        })
        loaded[index] = thread
      }
    }
    await Promise.all(Array.from({ length: THREAD_READ_CONCURRENCY }, readNext))
    loaded.sort((left, right) => right.recencyAt.localeCompare(left.recencyAt))
    setThreads(loaded)
    return loaded
  }, [client])

  useEffect(() => {
    let active = true
    setPhase('loading')
    setError(null)
    cursorRef.current = undefined
    void initializeClient()
      .then(() => singleThreadId ? [] : reloadThreads())
      .then(async (loaded) => {
        if (!active) return
        const stored = safeGetStorage(storageKey)
        const nextId =
          singleThreadId ??
          loaded.find((thread) => thread.threadId === stored)?.threadId ??
          loaded[0]?.threadId ??
          null
        selectedThreadIdRef.current = nextId
        setSelectedThreadId(nextId)
        if (nextId) await hydrateThread(nextId)
        else setSelectedThread(null)
        if (active) setPhase('ready')
      })
      .catch((cause) => {
        if (!active) return
        setError(publicError(cause))
        setPhase('failed')
      })
    return () => {
      active = false
    }
  }, [hydrateThread, initializeClient, reloadThreads, singleThreadId, storageKey])

  useEffect(() => {
    setStreamDisconnected(false)
    if (!selectedThreadId || phase !== 'ready') return
    return client.subscribe(
      {
        threadId: selectedThreadId,
        ...(cursorRef.current ? { cursor: cursorRef.current } : {}),
      },
      (notification) => {
        if (notification.method === 'events/batch') {
          applyEvents(notification.params.events)
          cursorRef.current = notification.params.cursor
        } else if (notification.method === 'events/checkpoint') {
          cursorRef.current = notification.params.cursor
        }
      },
      (cause) => {
        console.warn('[unified-chat] live event stream failed', cause)
        setStreamDisconnected(true)
        // The live stream is gone; reload the thread so a turn that finished
        // meanwhile does not stay rendered as streaming.
        void hydrateThread(selectedThreadId)
          .then((thread) => {
            if (selectedThreadIdRef.current === selectedThreadId) {
              setSelectedThread(thread)
            }
          })
          .catch(() => undefined)
      },
      () => {
        // A restarted runtime reloads the projection from its last durable
        // save, so its cursors can be lower than cursorRef. Re-read the thread
        // for a fresh cursor before resubscribing. The restart also opened a
        // new protocol connection, so drop the cached handshake: the next
        // request sends initialize + initialized on that connection.
        client.reset()
        void hydrateThread(selectedThreadId)
          .then((thread) => {
            if (selectedThreadIdRef.current !== selectedThreadId) return
            setSelectedThread(thread)
            setStreamEpoch((epoch) => epoch + 1)
          })
          .catch(() => setStreamDisconnected(true))
      }
    )
  }, [applyEvents, client, hydrateThread, phase, selectedThreadId, streamEpoch])

  const hasBackgroundActiveThread = useMemo(
    () =>
      threads.some(
        (thread) =>
          thread.threadId !== selectedThreadId &&
          thread.status.state === 'active'
      ),
    [selectedThreadId, threads]
  )

  useEffect(() => {
    if (phase !== 'ready' || !hasBackgroundActiveThread) return
    const timer = window.setInterval(() => {
      void reloadThreads().catch(() => undefined)
    }, 2500)
    return () => window.clearInterval(timer)
  }, [hasBackgroundActiveThread, phase, reloadThreads])

  const selectThread = useCallback(
    async (threadId: string) => {
      pinnedSelectionRef.current = {
        threadId,
        until: Date.now() + 2500,
      }
      setSelectedThreadId(threadId)
      selectedThreadIdRef.current = threadId
      setSelectedThread(
        threads.find((thread) => thread.threadId === threadId) ?? null
      )
      cursorRef.current = undefined
      setApprovals({})
      setUserInputs({})
      safeSetStorage(storageKey, threadId)
      setError(null)
      try {
        await hydrateThread(threadId)
      } catch {
        // A listed thread fails to load when the local runtime is down. The
        // transcript's lost-connection line reports that, not an error banner.
        setStreamDisconnected(true)
      }
    },
    [hydrateThread, storageKey, threads]
  )

  const projectThreads = useMemo(
    () =>
      projectId
        ? threads.filter(
            (thread) =>
              threadBelongsToProject(thread, projectId, threadProjectIds) &&
              thread.status.state !== 'closed'
          )
        : [],
    [projectId, threadProjectIds, threads]
  )

  useEffect(() => {
    if (singleThreadId || !projectId || phase !== 'ready') return
    const current = threads.find(
      (thread) => thread.threadId === selectedThreadIdRef.current
    )
    if (
      current &&
      current.status.state !== 'closed' &&
      (threadBelongsToProject(current, projectId, threadProjectIds) ||
        (pinnedSelectionRef.current?.threadId === current.threadId &&
          Date.now() < pinnedSelectionRef.current.until))
    ) {
      return
    }
    const nextId = projectThreads[0]?.threadId ?? null
    selectedThreadIdRef.current = nextId
    setSelectedThreadId(nextId)
    setSelectedThread(null)
    cursorRef.current = undefined
    setApprovals({})
    setUserInputs({})
    if (!nextId) {
      safeSetStorage(storageKey, null)
      return
    }
    safeSetStorage(storageKey, nextId)
    void hydrateThread(nextId).catch((cause) => setError(publicError(cause)))
  }, [hydrateThread, phase, projectId, projectThreads, singleThreadId, storageKey, threadProjectIds, threads])

  const sendTurn = useCallback(
    async (
      text: string,
      mode: 'default' | 'plan' | 'goal' = 'default',
      extra?: {
        attachments?: readonly ComposerAttachment[]
        reasoningEffort?: 'none' | 'minimal' | 'low' | 'medium' | 'high' | 'xhigh' | null
      }
    ): Promise<boolean> => {
      const readyAttachments = extra?.attachments ?? []
      if (
        operation ||
        phase !== 'ready' ||
        !projectId ||
        (!text.trim() && readyAttachments.length === 0)
      ) {
        return false
      }
      setOperation('sending')
      setError(null)
      try {
        let threadId =
          projectThreads.find((thread) => thread.threadId === selectedThreadId)
            ?.threadId ??
          projectThreads[0]?.threadId ??
          null
        let activeTurnModelRef = modelRef
        if (!threadId) {
          const newThreadModelRef = resolveModelRefForAccount(accountRef)
          activeTurnModelRef = newThreadModelRef
          const started = await client.request('thread/start', {
            projectId,
            ...(accountRef ? { accountRef } : {}),
            ...(newThreadModelRef ? { modelRef: newThreadModelRef } : {}),
            idempotencyKey: crypto.randomUUID(),
          })
          threadId = started.threadId
          selectedThreadIdRef.current = threadId
          setSelectedThreadId(threadId)
          safeSetStorage(storageKey, threadId)
        } else if (threadId !== selectedThreadId) {
          selectedThreadIdRef.current = threadId
          setSelectedThreadId(threadId)
          safeSetStorage(storageKey, threadId)
        }
        const promptParts = composerPromptParts(text, skills)
        if (mode === 'goal') {
          await (
            client.request as unknown as (
              m: string,
              p: Record<string, unknown>
            ) => Promise<unknown>
          )('thread/goal/set', {
            threadId,
            objective: promptParts
              .map((part) => part.type === 'text' ? part.text : skillPromptInstruction(part))
              .join('\n\n'),
            idempotencyKey: crypto.randomUUID(),
          })
        } else {
          const parts = [
            ...promptParts,
            ...readyAttachments.map((att) =>
              att.mediaType.startsWith('image/')
                ? {
                    type: 'image' as const,
                    content: {
                      artifactRef: att.url,
                      mediaType: att.mediaType,
                      name: att.name,
                      ...(att.byteLength ? { byteLength: att.byteLength } : {}),
                    },
                    detail: 'auto' as const,
                  }
                : {
                    type: 'file' as const,
                    content: {
                      artifactRef: att.url,
                      mediaType: att.mediaType,
                      name: att.name,
                      ...(att.byteLength ? { byteLength: att.byteLength } : {}),
                    },
                  }
            ),
          ]
          const effort = extra?.reasoningEffort ?? undefined
          await client.request('turn/start', {
            threadId,
            input: {
              schemaVersion: '1',
              parts,
            },
            ...(activeTurnModelRef || mode === 'plan' || effort
              ? {
                  options: {
                    ...(activeTurnModelRef
                      ? { modelRef: activeTurnModelRef }
                      : {}),
                    ...(effort ? { reasoningEffort: effort } : {}),
                    ...(mode === 'plan'
                      ? { collaborationModeRef: 'plan' }
                      : {}),
                  },
                }
              : {}),
            idempotencyKey: crypto.randomUUID(),
          })
        }
        if (threadId !== selectedThreadId || streamDisconnected) {
          await hydrateThread(threadId)
        }
        return true
      } catch (cause) {
        setError(publicError(cause))
        return false
      } finally {
        setOperation(null)
      }
    },
    [
      accountRef,
      client,
      hydrateThread,
      modelRef,
      operation,
      phase,
      projectId,
      projectThreads,
      streamDisconnected,
      resolveModelRefForAccount,
      selectedThreadId,
      skills,
      storageKey,
    ]
  )

  const steerTurn = useCallback(
    async (
      text: string,
      attachments: readonly ComposerAttachment[] = []
    ): Promise<boolean> => {
      const turn = latestInterruptibleTurn(selectedThread)
      if (!selectedThread || !turn || (!text.trim() && attachments.length === 0)) {
        return false
      }
      try {
        await client.request('turn/steer', {
          threadId: selectedThread.threadId,
          turnId: turn.turnId,
          input: {
            schemaVersion: '1',
            parts: [
              ...composerPromptParts(text, skills),
              ...attachments.map((att) =>
                att.mediaType.startsWith('image/')
                  ? {
                      type: 'image' as const,
                      content: {
                        artifactRef: att.url,
                        mediaType: att.mediaType,
                        name: att.name,
                      },
                      detail: 'auto' as const,
                    }
                  : {
                      type: 'file' as const,
                      content: {
                        artifactRef: att.url,
                        mediaType: att.mediaType,
                        name: att.name,
                      },
                    }
              ),
            ],
          },
          idempotencyKey: crypto.randomUUID(),
        })
        await hydrateThread(selectedThread.threadId)
        return true
      } catch (cause) {
        setError(publicError(cause))
        return false
      }
    },
    [client, hydrateThread, selectedThread, skills]
  )

  const interrupt = useCallback(async () => {
    const turn =
      latestInterruptibleTurn(selectedThread) ??
      (selectedThread?.status.blockers.includes('runtimeRecovery')
        ? selectedThread.turns?.data.at(-1)
        : undefined)
    if (!selectedThread || !turn || operation) return
    setOperation('interrupting')
    setError(null)
    try {
      await client.request('turn/interrupt', {
        threadId: selectedThread.threadId,
        turnId: turn.turnId,
        idempotencyKey: crypto.randomUUID(),
      })
      await hydrateThread(selectedThread.threadId)
    } catch (cause) {
      setError(publicError(cause))
    } finally {
      setOperation(null)
    }
  }, [client, hydrateThread, operation, selectedThread])

  const clearGoal = useCallback(async () => {
    if (!selectedThread?.goal || operation) return
    setOperation('responding')
    setError(null)
    try {
      await (
        client.request as unknown as (
          m: string,
          p: Record<string, unknown>
        ) => Promise<unknown>
      )('thread/goal/clear', {
        threadId: selectedThread.threadId,
        idempotencyKey: crypto.randomUUID(),
      })
      await hydrateThread(selectedThread.threadId)
    } catch (cause) {
      setError(publicError(cause))
    } finally {
      setOperation(null)
    }
  }, [client, hydrateThread, operation, selectedThread])

  const fork = useCallback(
    async (options?: {
      threadId?: string
      fromTurnId?: string
    }): Promise<string | null> => {
      const sourceThreadId = options?.threadId ?? selectedThread?.threadId
      if (!sourceThreadId || operation) return null
      setOperation('forking')
      setError(null)
      try {
        let forkedThreadId: string | null = null
        try {
          const result = await client.request('thread/fork', {
            threadId: sourceThreadId,
            ...(options?.fromTurnId ? { fromTurnId: options.fromTurnId } : {}),
            idempotencyKey: crypto.randomUUID(),
          })
          forkedThreadId = result.threadId
        } catch {
          // Historical threads from a prior app launch may need `thread/resume` first.
          await client.request('thread/resume', {
            threadId: sourceThreadId,
            idempotencyKey: crypto.randomUUID(),
          })
          const retried = await client.request('thread/fork', {
            threadId: sourceThreadId,
            ...(options?.fromTurnId ? { fromTurnId: options.fromTurnId } : {}),
            idempotencyKey: crypto.randomUUID(),
          })
          forkedThreadId = retried.threadId
        }
        // A single-thread host opens the fork in its own native tab.
        if (singleThreadId) return forkedThreadId
        await reloadThreads()
        await selectThread(forkedThreadId)
        return forkedThreadId
      } catch (cause) {
        setError(publicError(cause))
        return null
      } finally {
        setOperation(null)
      }
    },
    [client, operation, reloadThreads, selectThread, selectedThread, singleThreadId]
  )

  const review = useCallback(async () => {
    if (!selectedThread || operation) return
    setOperation('reviewing')
    setError(null)
    try {
      await client.request('review/start', {
        threadId: selectedThread.threadId,
        ...(selectedThread.turns?.data.at(-1)?.turnId
          ? { turnId: selectedThread.turns.data.at(-1)!.turnId }
          : {}),
        idempotencyKey: crypto.randomUUID(),
      })
      await hydrateThread(selectedThread.threadId)
    } catch (cause) {
      setError(publicError(cause))
    } finally {
      setOperation(null)
    }
  }, [client, hydrateThread, operation, selectedThread])

  /** Resolves null when the thread closed, otherwise the error message (also set as `error`). */
  const close = useCallback(
    async (targetThreadId?: string): Promise<string | null> => {
      const closingId = targetThreadId ?? selectedThread?.threadId
      if (!closingId) return 'No conversation to close.'
      if (operation) return 'Another action is still running. Try again in a moment.'
      setOperation('closing')
      setError(null)
      try {
        await client.request('thread/close', {
          threadId: closingId,
          idempotencyKey: crypto.randomUUID(),
        })
        if (closingId === selectedThreadIdRef.current) {
          selectedThreadIdRef.current = null
          setSelectedThreadId(null)
          setSelectedThread(null)
          cursorRef.current = undefined
          setApprovals({})
          setUserInputs({})
          safeSetStorage(storageKey, null)
        }
        await reloadThreads()
        return null
      } catch (cause) {
        const message = publicError(cause)
        setError(message)
        return message
      } finally {
        setOperation(null)
      }
    },
    [client, operation, reloadThreads, selectedThread, storageKey]
  )

  const respondApproval = useCallback(
    async (approval: AgentApproval, choiceId: string, message?: string) => {
      if (operation) return
      setOperation('responding')
      setError(null)
      try {
        await client.request('approval/respond', {
          threadId: approval.threadId,
          approvalId: approval.approvalId,
          choiceId,
          ...(message ? { message } : {}),
          idempotencyKey: crypto.randomUUID(),
        })
        await hydrateThread(approval.threadId)
      } catch (cause) {
        const msg = publicError(cause)
        if (
          /not pending|unknown server request|stale|generation fence/i.test(msg)
        ) {
          setApprovals((current) => {
            const existing = current[approval.approvalId]
            if (!existing) return current
            return {
              ...current,
              [approval.approvalId]: {
                ...existing,
                status: 'expired',
              },
            }
          })
          const chosen = approval.choices.find((c) => c.choiceId === choiceId)
          if (chosen?.decision === 'allow') {
            setError(
              'This approval belonged to an earlier closed session and has expired. Send a new message or retry the turn to run it now.'
            )
          }
        } else {
          setError(msg)
        }
      } finally {
        setOperation(null)
      }
    },
    [client, hydrateThread, operation]
  )

  const respondUserInput = useCallback(
    async (request: AgentUserInput, answers: Record<string, string[]>) => {
      if (operation) return
      setOperation('responding')
      setError(null)
      try {
        await client.request('user-input/respond', {
          threadId: request.threadId,
          inputRequestId: request.inputRequestId,
          answers,
          idempotencyKey: crypto.randomUUID(),
        })
        await hydrateThread(request.threadId)
      } catch (cause) {
        setError(publicError(cause))
      } finally {
        setOperation(null)
      }
    },
    [client, hydrateThread, operation]
  )

  const pendingApprovals = useMemo(
    () =>
      Object.values(approvals).filter(
        (approval) =>
          approval.threadId === selectedThreadId &&
          approval.status === 'pending'
      ),
    [approvals, selectedThreadId]
  )

  // Approvals a Noop "always allow" command rule answered, shown as transcript markers.
  const ruleApprovals = useMemo(
    () =>
      Object.values(approvals).filter(
        (approval) =>
          approval.threadId === selectedThreadId &&
          Boolean(approval.autoApprovedByRule)
      ),
    [approvals, selectedThreadId]
  )

  const pendingUserInputs = useMemo(
    () =>
      Object.values(userInputs).filter(
        (request) =>
          request.threadId === selectedThreadId &&
          request.status === 'pending'
      ),
    [selectedThreadId, userInputs]
  )

  const pendingBrowserTools = useMemo(
    () =>
      selectedThread?.turns?.data.flatMap((turn) =>
        turn.items.filter(
          (item): item is AgentToolCall =>
            item.type === 'toolCall' &&
            item.status === 'inProgress' &&
            item.toolCallKind === 'dynamic' &&
            item.tool.namespace === 'noop' &&
            item.tool.name.startsWith('browser_')
        )
      ) ?? [],
    [selectedThread]
  )

  const respondTool = useCallback(
    async (
      toolCall: AgentToolCall,
      output: {
        success: boolean
        content: Array<{ type: 'text'; text: string }>
      }
    ) => {
      if (!selectedThread) return false
      try {
        await client.request('tool/respond', {
          threadId: selectedThread.threadId,
          itemId: toolCall.itemId,
          output,
          idempotencyKey: crypto.randomUUID(),
        })
        await hydrateThread(selectedThread.threadId)
        return true
      } catch (cause) {
        setError(publicError(cause))
        return false
      }
    },
    [client, hydrateThread, selectedThread]
  )

  const reconnect = useCallback(async () => {
    setPhase('loading')
    setError(null)
    client.reset()
    try {
      await initializeClient()
      const loaded = await reloadThreads()
      const nextId =
        loaded.find((thread) => thread.threadId === selectedThreadId)
          ?.threadId ??
        loaded[0]?.threadId ??
        null
      selectedThreadIdRef.current = nextId
      setSelectedThreadId(nextId)
      if (nextId) await hydrateThread(nextId)
      else setSelectedThread(null)
      setPhase('ready')
    } catch (cause) {
      setError(publicError(cause))
      setPhase('failed')
    }
  }, [client, hydrateThread, initializeClient, reloadThreads, selectedThreadId])

  const retry = useCallback(async () => {
    setPhase('loading')
    setError(null)
    client.reset()
    try {
      if (client.restartRuntime) {
        const availability = await client.restartRuntime()
        if (!availability.available) {
          throw new Error(availability.message)
        }
      }
      await initializeClient()
      await reloadThreads()
      if (selectedThreadId) await hydrateThread(selectedThreadId)
      setPhase('ready')
    } catch (cause) {
      setError(publicError(cause))
      setPhase('failed')
    }
  }, [client, hydrateThread, initializeClient, reloadThreads, selectedThreadId])

  const toastNotices = useMemo(
    () => warnings.filter((warning) => classifyNotice(warning) === 'toast'),
    [warnings]
  )

  return {
    codexModels,
    selectedCodexModel,
    selectThreadModel,
    claudeModels,
    // Only a provider retry in flight belongs inline above the transcript.
    // Config/deprecation/MCP notices go to `toastNotices` (see notice-model).
    retryNotices: warnings.filter(
      (warning) =>
        warning.threadId === selectedThreadId &&
        classifyNotice(warning) === 'retry'
    ),
    // Not thread-scoped: config warnings arrive on the runtime session too.
    toastNotices,
    phase,
    threads: projectThreads,
    allThreads: threads,
    reloadThreads,
    selectedThread,
    selectedThreadId,
    pendingApprovals,
    ruleApprovals,
    pendingUserInputs,
    pendingBrowserTools,
    usage,
    warnings,
    operation,
    error,
    streamDisconnected,
    selectThread,
    sendTurn,
    steerTurn,
    interrupt,
    clearGoal,
    fork,
    close,
    review,
    respondApproval,
    respondUserInput,
    respondTool,
    retry,
    reconnect,
  }
}

function upsertThread(threads: AgentThread[], thread: AgentThread) {
  return [
    thread,
    ...threads.filter((item) => item.threadId !== thread.threadId),
  ].sort((left, right) => right.recencyAt.localeCompare(left.recencyAt))
}

function applyResourceEventToThreads(
  threads: AgentThread[],
  envelope: AgentProtocolEvent
) {
  if (envelope.event.type === 'thread.changed') {
    return upsertThread(threads, envelope.event.thread)
  }
  return threads.map((thread) =>
    thread.threadId === envelope.threadId
      ? (applyResourceEventToThread(thread, envelope) ?? thread)
      : thread
  )
}

function applyResourceEventToThread(
  thread: AgentThread | null,
  envelope: AgentProtocolEvent
) {
  if (envelope.event.type === 'thread.changed') {
    return !thread || thread.threadId === envelope.threadId
      ? envelope.event.thread
      : thread
  }
  if (!thread || thread.threadId !== envelope.threadId) return thread
  if (envelope.event.type === 'turn.changed') {
    return {
      ...thread,
      turns: {
        data: upsertTurn(thread.turns?.data ?? [], envelope.event.turn),
      },
    }
  }
  if (envelope.event.type === 'item.changed') {
    const item = envelope.event.item
    const turns = thread.turns?.data ?? []
    return {
      ...thread,
      turns: {
        data: turns.map((turn) =>
          turn.turnId === item.turnId
            ? {
                ...turn,
                items: upsertItem(turn.items, item),
              }
            : turn
        ),
      },
    }
  }
  return thread
}

function upsertTurn(turns: AgentTurn[], turn: AgentTurn) {
  const index = turns.findIndex((item) => item.turnId === turn.turnId)
  if (index === -1) return [...turns, turn]
  return turns.map((item, itemIndex) => (itemIndex === index ? turn : item))
}

function upsertItem(items: AgentItem[], item: AgentItem) {
  const index = items.findIndex((current) => current.itemId === item.itemId)
  if (index === -1) return [...items, item]
  return items.map((current, itemIndex) =>
    itemIndex === index ? item : current
  )
}

function latestInterruptibleTurn(thread: AgentThread | null) {
  return thread?.turns?.data
    .filter((turn) =>
      ['accepted', 'queued', 'inProgress'].includes(turn.status)
    )
    .at(-1)
}

function publicError(cause: unknown) {
  return cause instanceof Error
    ? // Drop Electron's IPC wrapper so only the main process's message shows.
      cause.message
        .replace(/^Error invoking remote method '[^']+': (\w*Error: )?/, '')
        .slice(0, 500)
    : 'Agent Protocol request failed.'
}
