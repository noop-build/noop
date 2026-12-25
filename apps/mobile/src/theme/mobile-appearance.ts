import AsyncStorage from '@react-native-async-storage/async-storage'
import { useSyncExternalStore } from 'react'
import { AppState, Appearance } from 'react-native'
import {
  accentFromColor,
  blueAccent,
  coralAccent,
  setThemeAccent,
  setThemeBase
} from '@noop-ui/mobile/theme/theme'

// Same choices as desktop's theme setting; System follows the phone.
export type MobileAppearancePreference = 'system' | 'light' | 'dark'

// The built-in accents by the name the app saves, or a custom color as lowercase `#rrggbb`.
export type MobileAccentPreference = 'blue' | 'coral' | `#${string}`
const accentPresets = { blue: blueAccent, coral: coralAccent }
const CUSTOM_ACCENT_PATTERN = /^#[0-9a-f]{6}$/

const APPEARANCE_KEY = 'orca:appearance'
const ACCENT_KEY = 'orca:accent'

let preference: MobileAppearancePreference = 'system'
let accent: MobileAccentPreference = 'blue'
// A choice made while the saved one is still loading wins over the stale read.
let chosenThisLaunch = false
let accentChosenThisLaunch = false
let started: Promise<void> | null = null
const preferenceListeners = new Set<() => void>()

function isAppearancePreference(value: unknown): value is MobileAppearancePreference {
  return value === 'system' || value === 'light' || value === 'dark'
}

export function isAccentPreference(value: unknown): value is MobileAccentPreference {
  return (
    value === 'blue' ||
    value === 'coral' ||
    (typeof value === 'string' && CUSTOM_ACCENT_PATTERN.test(value))
  )
}

function notifyPreferenceListeners(): void {
  for (const listener of preferenceListeners) {
    listener()
  }
}

// Appearance carries the override too, so native alerts, pickers, the keyboard and WebViews match the app.
function applyAppearance(): void {
  // iOS flips the trait collection while snapshotting a backgrounded app; settle on return instead.
  if (AppState.currentState === 'background') {
    return
  }
  setThemeBase(Appearance.getColorScheme() === 'light' ? 'light' : 'dark')
}

function adoptPreference(next: MobileAppearancePreference): void {
  preference = next
  Appearance.setColorScheme(next === 'system' ? 'unspecified' : next)
  applyAppearance()
  notifyPreferenceListeners()
}

function adoptAccent(next: MobileAccentPreference): void {
  accent = next
  setThemeAccent(next === 'blue' || next === 'coral' ? accentPresets[next] : accentFromColor(next))
  notifyPreferenceListeners()
}

// Resolves once the saved choices are applied, so the splash can cover the first themed frame.
export function startMobileAppearance(): Promise<void> {
  if (started !== null) {
    return started
  }
  applyAppearance()
  Appearance.addChangeListener(applyAppearance)
  AppState.addEventListener('change', (state) => {
    if (state === 'active') {
      applyAppearance()
    }
  })
  started = Promise.all([
    AsyncStorage.getItem(APPEARANCE_KEY)
      .then((stored) => {
        if (!chosenThisLaunch && isAppearancePreference(stored) && stored !== preference) {
          adoptPreference(stored)
        }
      })
      .catch(() => undefined),
    AsyncStorage.getItem(ACCENT_KEY)
      .then((stored) => {
        if (!accentChosenThisLaunch && isAccentPreference(stored) && stored !== accent) {
          adoptAccent(stored)
        }
      })
      .catch(() => undefined)
  ]).then(() => undefined)
  return started
}

export function setMobileAppearancePreference(next: MobileAppearancePreference): Promise<void> {
  chosenThisLaunch = true
  adoptPreference(next)
  return AsyncStorage.setItem(APPEARANCE_KEY, next)
}

export function setMobileAccentPreference(next: MobileAccentPreference): Promise<void> {
  accentChosenThisLaunch = true
  adoptAccent(next)
  return AsyncStorage.setItem(ACCENT_KEY, next)
}

function subscribePreference(listener: () => void): () => void {
  preferenceListeners.add(listener)
  return () => {
    preferenceListeners.delete(listener)
  }
}

export function useMobileAppearancePreference(): MobileAppearancePreference {
  return useSyncExternalStore(subscribePreference, () => preference)
}

export function useMobileAccentPreference(): MobileAccentPreference {
  return useSyncExternalStore(subscribePreference, () => accent)
}
