import { useEffect, useSyncExternalStore } from 'react'
import type { BotRecord, BotTemplate } from '../../core/bots'
import type { DesktopBotsSnapshot } from '../../shared/desktop-api'
import { ipcErrorMessage } from '@noop-build/unified-chat-ui'

/**
 * One shared bots snapshot for every component (Bots page, chat header,
 * orchestration rows). Main pushes a fresh snapshot on every change.
 */
type BotsState = {
  snapshot: DesktopBotsSnapshot | null
  templates: readonly BotTemplate[]
  error: string | null
}

let state: BotsState = { snapshot: null, templates: [], error: null }
const listeners = new Set<() => void>()
let started = false

function setState(patch: Partial<BotsState>) {
  state = { ...state, ...patch }
  for (const listener of listeners) listener()
}

function start() {
  if (started) return
  started = true
  const api = window.noopDesktop.bots
  api.onChange((snapshot) => setState({ snapshot, error: null }))
  void api
    .getSnapshot()
    .then((snapshot) => setState({ snapshot, error: null }))
    .catch((error: unknown) =>
      setState({ error: ipcErrorMessage(error) })
    )
  void api
    .templates()
    .then((templates) => setState({ templates }))
    .catch(() => undefined)
}

function subscribe(listener: () => void) {
  listeners.add(listener)
  return () => {
    listeners.delete(listener)
  }
}

function getState() {
  return state
}

export function useBots() {
  useEffect(start, [])
  const current = useSyncExternalStore(subscribe, getState)
  return current
}

export function findBot(
  snapshot: DesktopBotsSnapshot | null,
  botId: string | null | undefined
): BotRecord | null {
  if (!snapshot || !botId) return null
  return snapshot.bots.find((bot) => bot.botId === botId) ?? null
}
