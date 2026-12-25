import { useSyncExternalStore } from 'react'
import type { ThemeBase } from '@noop-ui/mobile/theme/theme'
import { useTheme } from '@noop-ui/mobile/theme/use-theme'
import { getMobileUiRevision, subscribeMobileUiLanguage } from '../i18n/mobile-i18n'

// Call in every app component that reads `colors` or themed styles while rendering, so a theme change repaints it.
// A language switch repaints the same components, so labels built by helpers during render follow it too.
export function useMobileColorScheme(): ThemeBase {
  useSyncExternalStore(subscribeMobileUiLanguage, getMobileUiRevision)
  return useTheme().base
}
