import { Pressable, View } from 'react-native'
import type { LucideIcon } from 'lucide-react-native'
import { colors, feedback, radii } from './theme/theme'
import { themedStyleSheet } from './theme/themed-styles'
import { useTheme } from './theme/use-theme'

type IconButtonProps = {
  icon: LucideIcon
  /** What the button does, for screen readers; there is no visible text. */
  label: string
  onPress: () => void
}

/**
 * A small icon on a solid 24 pt disc, such as a field's clear button. The disc reads as a control
 * where a bare icon looked decorative; the target is 36 pt, and 52 pt with its hit slop.
 */
export function IconButton({ icon: Icon, label, onPress }: IconButtonProps) {
  useTheme()
  return (
    <Pressable
      style={({ pressed }) => [styles.target, pressed && styles.pressed]}
      onPress={onPress}
      hitSlop={8}
      accessibilityRole="button"
      accessibilityLabel={label}
    >
      <View style={styles.disc}>
        <Icon size={12} color={colors.surfaceBright} strokeWidth={2.6} />
      </View>
    </Pressable>
  )
}

const styles = themedStyleSheet(() => ({
  target: {
    minWidth: 36,
    minHeight: 36,
    alignItems: 'center',
    justifyContent: 'center'
  },
  pressed: { opacity: feedback.pressedOpacity },
  disc: {
    width: 24,
    height: 24,
    borderRadius: radii.pill,
    alignItems: 'center',
    justifyContent: 'center',
    backgroundColor: colors.textMuted
  }
}))
