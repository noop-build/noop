import { useEffect, useSyncExternalStore } from 'react'
import type { MemoryEvent } from '../../core/bots'
import { mergeMemoryEvents } from '@noop-build/unified-chat-ui'

/**
 * Recent memory writes (by bots or the user), newest first, shared by the
 * transcript indicators and the Bots page. Seeded from the event log once,
 * then kept current from main's live `memory.onEvent` stream.
 */
let events: readonly MemoryEvent[] = []
const listeners = new Set<() => void>()
let started = false

function publish(next: readonly MemoryEvent[]) {
  events = next
  for (const listener of listeners) listener()
}

function start() {
  if (started) return
  started = true
  const api = window.noopDesktop.memory
  api.onEvent((event) => publish(mergeMemoryEvents(events, [event])))
  void api
    .events({ limit: 100 })
    .then((past) => publish(mergeMemoryEvents(events, past)))
    .catch(() => undefined)
}

function subscribe(listener: () => void) {
  listeners.add(listener)
  return () => {
    listeners.delete(listener)
  }
}

function getEvents() {
  return events
}

export function useMemoryEvents() {
  useEffect(start, [])
  return useSyncExternalStore(subscribe, getEvents)
}
