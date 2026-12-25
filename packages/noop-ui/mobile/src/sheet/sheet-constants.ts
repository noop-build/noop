import { Easing, useReducedMotion } from 'react-native-reanimated'
import { useReducedMotionEnabled } from '../platform/use-reduced-motion'
import { SHEET_CURVE } from '../motion/sheet-motion-values'

export const SHEET_EASING = Easing.bezier(...SHEET_CURVE)
export const SHEET_SHOW_DURATION_MS = 480
export const SHEET_HIDE_DURATION_MS = 300

/**
 * Reduce Motion as soon as it is known: the live accessibility value once read, Reanimated's
 * launch-time value before that, so a drawer opened on mount never slides under Reduce Motion.
 */
export function useSheetReducedMotion(): boolean {
  const launchValue = useReducedMotion()
  return useReducedMotionEnabled() ?? launchValue
}
