import { View, StyleSheet } from 'react-native'
import { colors, radii } from './theme/theme'
import { useTheme } from './theme/use-theme'

export type StatusTone = 'success' | 'warning' | 'danger' | 'muted'

export function statusToneColor(tone: StatusTone): string {
  switch (tone) {
    case 'success':
      return colors.statusGreen
    case 'warning':
      return colors.statusAmber
    case 'danger':
      return colors.statusRed
    case 'muted':
      return colors.textMuted
  }
}

/** A small round mark in a state's tone; pair it with text that names the state. */
export function StatusDot({ tone }: { tone: StatusTone }) {
  useTheme()
  return <View style={[styles.dot, { backgroundColor: statusToneColor(tone) }]} />
}

const styles = StyleSheet.create({
  dot: {
    width: 8,
    height: 8,
    borderRadius: radii.pill
  }
})
