import { useSyncExternalStore } from 'react'
import { getTheme, subscribeTheme, type Theme } from './theme'

// Call in every component that reads `colors` or themed styles while rendering, so a base or accent change repaints it.
export function useTheme(): Theme {
  return useSyncExternalStore(subscribeTheme, getTheme)
}
