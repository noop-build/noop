import { useEffect, useState, type RefObject } from 'react'
import type {
  ComposerFollowUpBehavior,
  ComposerSteerChordPreview,
} from '../../composer-model'

export const STEER_CHORD_HOLD_MS = 150

function isMacLikePlatform(): boolean {
  if (typeof navigator === 'undefined') return false
  const platform =
    (navigator as Navigator & { userAgentData?: { platform?: string } })
      .userAgentData?.platform ||
    navigator.platform ||
    ''
  return /mac|iphone|ipad|ipod/i.test(platform)
}

export function getSubmitChordShortcutLabel(): string {
  return isMacLikePlatform() ? '⌘⏎' : 'Ctrl+Enter'
}

/**
 * 1:1 port of Orca's `useNativeChatSteerChordPreview`:
 * While Cmd (macOS) or Ctrl (Windows/Linux) is held alone inside the composer
 * for >=150ms, previews what Cmd/Ctrl+Enter will do (`Steer`, `Queue`, or `Steer queued`).
 */
export function useSteerChordPreview(
  rootRef: RefObject<HTMLElement | null>,
  state: {
    alternateSend?: ComposerFollowUpBehavior
    hasDraft: boolean
    chordSteersHead: boolean
  },
  steerHead: (() => unknown) | undefined,
  sendAlternate: () => void,
  pickerOpen: boolean
): {
  preview: ComposerSteerChordPreview | null
  runPreview: () => void
} {
  const [chord, setChord] = useState<'up' | 'down' | 'held'>('up')
  const held = chord === 'held'
  const steersHead = state.chordSteersHead && steerHead !== undefined
  const enabled = state.alternateSend !== undefined || steersHead

  useEffect(() => {
    const element = rootRef.current
    if (!element || !enabled) return
    const mac = isMacLikePlatform()
    const chordKey = mac ? 'Meta' : 'Control'
    const release = () => setChord('up')

    const onKeyDown = (event: KeyboardEvent) => {
      const otherModifier =
        event.shiftKey || event.altKey || (mac ? event.ctrlKey : event.metaKey)
      if (event.key !== chordKey || event.isComposing || otherModifier) {
        release()
      } else if (!event.repeat) {
        setChord((current) => (current === 'up' ? 'down' : current))
      }
    }
    const onKeyUp = (event: KeyboardEvent) => {
      if (event.key === chordKey) release()
    }

    element.addEventListener('keydown', onKeyDown)
    element.addEventListener('keyup', onKeyUp)
    element.addEventListener('focusout', release)
    element.addEventListener('compositionstart', release)
    return () => {
      element.removeEventListener('keydown', onKeyDown)
      element.removeEventListener('keyup', onKeyUp)
      element.removeEventListener('focusout', release)
      element.removeEventListener('compositionstart', release)
      release()
    }
  }, [enabled, rootRef])

  useEffect(() => {
    if (chord !== 'down') return
    const timer = setTimeout(() => {
      setChord(typeof document !== 'undefined' && document.hasFocus() ? 'held' : 'up')
    }, STEER_CHORD_HOLD_MS)
    return () => clearTimeout(timer)
  }, [chord])

  useEffect(() => {
    if (!held) return
    const release = () => setChord('up')
    const onHidden = () => {
      if (document.hidden) release()
    }
    window.addEventListener('blur', release)
    document.addEventListener('visibilitychange', onHidden)
    return () => {
      window.removeEventListener('blur', release)
      document.removeEventListener('visibilitychange', onHidden)
    }
  }, [held])

  const preview: ComposerSteerChordPreview | null =
    !held || pickerOpen
      ? null
      : state.hasDraft
        ? (state.alternateSend ?? null)
        : steersHead
          ? 'steer-queued'
          : null

  const runPreview = () => {
    if (preview === 'steer-queued') {
      steerHead?.()
    } else if (preview) {
      sendAlternate()
    }
  }

  return { preview, runPreview }
}
