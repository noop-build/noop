import { useCallback, useEffect, useRef, useState } from 'react'
import { AccessibilityInfo, StyleSheet, Text, View } from 'react-native'
import { colors, radii, spacing } from './theme/theme'
import { themedStyleSheet } from './theme/themed-styles'
import { useTheme } from './theme/use-theme'

/** A message that shows for three seconds, for surfaces that cover the session's own toast. */
export function useToast() {
  const [message, setMessage] = useState<string | null>(null)
  const timer = useRef<ReturnType<typeof setTimeout> | undefined>(undefined)
  useEffect(() => () => clearTimeout(timer.current), [])
  const showToast = useCallback((text: string) => {
    clearTimeout(timer.current)
    setMessage(text)
    // The toast has no focus or live region, so announce it on both platforms.
    AccessibilityInfo.announceForAccessibility(text)
    timer.current = setTimeout(() => setMessage(null), 3_000)
  }, [])
  return { message, showToast }
}

export function Toast({
  message,
  bottomInset
}: {
  message: string | null
  bottomInset: number
}) {
  useTheme()
  // The live region stays mounted so a screen reader hears the message appear; the page has no announceForAccessibility.
  return (
    <View
      accessibilityLiveRegion="polite"
      pointerEvents="none"
      style={[styles.toast, { bottom: bottomInset + spacing.lg }]}
    >
      {message ? <Text style={styles.text}>{message}</Text> : null}
    </View>
  )
}

const styles = themedStyleSheet(() => ({
  toast: {
    position: 'absolute',
    alignSelf: 'center',
    left: 0,
    right: 0,
    alignItems: 'center'
  },
  text: {
    backgroundColor: colors.bgRaised,
    borderWidth: StyleSheet.hairlineWidth,
    borderColor: colors.borderSubtle,
    color: colors.textPrimary,
    fontSize: 13,
    paddingHorizontal: spacing.lg,
    paddingVertical: spacing.sm,
    borderRadius: radii.surface,
    overflow: 'hidden'
  }
}))
