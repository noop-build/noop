import type { ReactNode } from 'react'
import { Text, View } from 'react-native'
import { colors, spacing } from '@noop-ui/mobile/theme/theme'
import { themedStyleSheet } from '@noop-ui/mobile/theme/themed-styles'
import { useMobileColorScheme } from '../../theme/use-mobile-color-scheme'

/** A Home tab's title row: the tab's name and an optional icon button. */
export function MobileHomeTabHeader(props: { title: string; trailing?: ReactNode }) {
  useMobileColorScheme()
  return (
    <View style={styles.bar}>
      <Text style={styles.title} numberOfLines={1} accessibilityRole="header">
        {props.title}
      </Text>
      {props.trailing}
    </View>
  )
}

const styles = themedStyleSheet(() => ({
  bar: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    minHeight: 44,
    paddingLeft: spacing.lg + spacing.xs,
    paddingRight: spacing.sm
  },
  title: {
    flexShrink: 1,
    fontSize: 22,
    fontWeight: '700',
    letterSpacing: -0.4,
    color: colors.textPrimary
  }
}))
