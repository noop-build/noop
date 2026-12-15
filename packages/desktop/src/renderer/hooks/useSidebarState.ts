import { useEffect, useSyncExternalStore } from 'react'
import {
  emptySidebarState,
  type SidebarState,
  type SidebarStatePatch,
} from '../../shared/bot-sidebar-model'

/**
 * The bot sidebar layout (sidebar.v1.json, owned by main). Updates apply
 * locally first, then go to main; main's pushes are ignored while a local
 * update is still in flight so they cannot roll it back.
 */
let state: SidebarState = emptySidebarState()
let pending = 0
const listeners = new Set<() => void>()
let started = false

function setState(next: SidebarState) {
  state = next
  for (const listener of listeners) listener()
}

function start() {
  if (started) return
  started = true
  const api = window.noopDesktop.sidebar
  api.onChange((next) => {
    if (pending === 0) setState(next)
  })
  void api
    .get()
    .then((next) => {
      if (pending === 0) setState(next)
    })
    .catch((error: unknown) => console.error('[sidebar] failed to load', error))
}

export function updateSidebar(patch: SidebarStatePatch) {
  setState({ ...state, ...patch })
  pending += 1
  void window.noopDesktop.sidebar
    .update(patch)
    .then((next) => {
      pending -= 1
      if (pending === 0) setState(next)
    })
    .catch((error: unknown) => {
      pending -= 1
      console.error('[sidebar] failed to save', error)
    })
}

/** The latest state, for event handlers that build the next patch. */
export function getSidebarState() {
  return state
}

function subscribe(listener: () => void) {
  listeners.add(listener)
  return () => {
    listeners.delete(listener)
  }
}

export function useSidebarState() {
  useEffect(start, [])
  return useSyncExternalStore(subscribe, getSidebarState)
}
