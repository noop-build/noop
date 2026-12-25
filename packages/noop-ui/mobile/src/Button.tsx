import { ActivityIndicator, Pressable, StyleSheet, Text, View } from 'react-native'
import type { LucideIcon } from 'lucide-react-native'
import { colors, feedback, radii, spacing, typography } from './theme/theme'
import { themedStyleSheet } from './theme/themed-styles'
import { useTheme } from './theme/use-theme'

/**
 * - `primary`: the main action. `danger`: a destructive one. `merge`: the one action that lands a
 *   pull request, in desktop's merge green.
 * - `secondary`: the other choice beside a primary in a dialog. `ghost`: a quiet text-only choice.
 * - `outlined`: a small action on a page, such as Retry in an empty or failed state.
 */
export type ButtonVariant = 'primary' | 'secondary' | 'ghost' | 'outlined' | 'danger' | 'merge'

/** `large`: a sheet's full-width action (48 pt). `medium`: a dialog's buttons. `small`: a page action (32 pt). */
export type ButtonSize = 'large' | 'medium' | 'small'

type ButtonProps = {
  label: string
  onPress: () => void
  variant?: ButtonVariant
  size?: ButtonSize
  icon?: LucideIcon
  disabled?: boolean
  /** Working on a press: a spinner takes the label's place and the button stops taking taps. */
  busy?: boolean
  accessibilityHint?: string
  testID?: string
}

function foregroundColor(variant: ButtonVariant): string {
  switch (variant) {
    case 'primary':
      return colors.bgBase
    case 'secondary':
    case 'ghost':
      return colors.textSecondary
    case 'outlined':
      return colors.textPrimary
    case 'danger':
      return colors.onStatusRed
    case 'merge':
      return colors.onMergeGreen
  }
}

export function Button({
  label,
  onPress,
  variant = 'primary',
  size = 'large',
  icon: Icon,
  disabled = false,
  busy = false,
  accessibilityHint,
  testID
}: ButtonProps) {
  useTheme()
  const foreground = foregroundColor(variant)
  return (
    <Pressable
      style={({ pressed }) => [
        styles.button,
        styles[size],
        styles[variant],
        pressed && styles.pressed,
        disabled && !busy && styles.disabled
      ]}
      disabled={disabled || busy}
      onPress={onPress}
      hitSlop={size === 'small' ? 8 : undefined}
      accessibilityRole="button"
      accessibilityLabel={label}
      accessibilityHint={accessibilityHint}
      accessibilityState={{ disabled, busy }}
      testID={testID}
    >
      {/* Busy hides the content but keeps its box, so the button does not change size. */}
      <View style={[styles.content, busy && styles.hidden]}>
        {Icon ? <Icon size={17} color={foreground} strokeWidth={2.2} /> : null}
        <Text
          style={[styles.label, labelStyles[size], variant === 'ghost' && styles.ghostLabel, { color: foreground }]}
          numberOfLines={1}
        >
          {label}
        </Text>
      </View>
      {busy ? (
        <View style={styles.spinner}>
          <ActivityIndicator size="small" color={foreground} />
        </View>
      ) : null}
    </Pressable>
  )
}

const labelStyles = StyleSheet.create({
  large: { fontSize: 15 },
  medium: { fontSize: typography.bodySize },
  small: { fontSize: 13 }
})

const styles = themedStyleSheet(() => ({
  button: {
    borderRadius: radii.control,
    alignItems: 'center',
    justifyContent: 'center'
  },
  large: { minHeight: 48, paddingHorizontal: spacing.lg },
  medium: { paddingVertical: spacing.sm + 2, paddingHorizontal: spacing.lg },
  small: { minHeight: 32, paddingHorizontal: 14 },
  content: { flexDirection: 'row', gap: spacing.sm, alignItems: 'center' },
  hidden: { opacity: 0 },
  spinner: { ...StyleSheet.absoluteFill, alignItems: 'center', justifyContent: 'center' },
  primary: { backgroundColor: colors.textPrimary },
  secondary: { backgroundColor: colors.sheetGroup },
  ghost: {},
  outlined: {
    backgroundColor: colors.bgRaised,
    borderWidth: StyleSheet.hairlineWidth,
    borderColor: colors.borderSubtle
  },
  danger: { backgroundColor: colors.statusRed },
  merge: { backgroundColor: colors.mergeGreen },
  pressed: { opacity: feedback.pressedOpacity },
  disabled: { opacity: feedback.disabledOpacity },
  label: { flexShrink: 1, fontWeight: '600' },
  ghostLabel: { fontWeight: '500' }
}))
