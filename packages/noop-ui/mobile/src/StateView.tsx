import { useState, type ReactNode } from 'react'
import { ActivityIndicator, Pressable, Text, View } from 'react-native'
import type { LucideIcon } from 'lucide-react-native'
import { Button } from './Button'
import { colors, spacing, typography, pressedStyle } from './theme/theme'
import { themedStyleSheet } from './theme/themed-styles'
import { useTheme } from './theme/use-theme'

export type StateAction = { label: string; onPress: () => void }

/** Raw text a person can open for support, behind a toggle with these two labels. */
export type StateDetails = { text: string; showLabel: string; hideLabel: string }

type StateViewProps = {
  /** Omitted while loading, which shows a spinner instead. */
  icon?: LucideIcon
  /** A non-Lucide mark, such as a provider logo, drawn where the icon goes. */
  iconElement?: ReactNode
  title: string
  message?: string | null
  details?: StateDetails | null
  action?: StateAction | null
  loading?: boolean
  /** Keeps the content centred above a floating bottom bar. */
  bottomInset?: number
  /** Full-width content under the message, such as a list of choices. */
  children?: ReactNode
}

/** Every screen's loading, empty, no-match, error and offline state: icon, title, one sentence, one action. */
export function StateView({
  icon: Icon,
  iconElement,
  title,
  message,
  details,
  action,
  loading = false,
  bottomInset = 0,
  children
}: StateViewProps) {
  useTheme()
  return (
    <View style={[styles.state, { paddingBottom: spacing.xl + bottomInset }]}>
      {loading ? (
        <ActivityIndicator size="small" color={colors.textSecondary} />
      ) : Icon ? (
        <Icon size={24} color={colors.textMuted} strokeWidth={1.75} />
      ) : (
        iconElement
      )}
      <Text style={loading ? styles.message : styles.title}>{title}</Text>
      {message ? <Text style={styles.message}>{message}</Text> : null}
      {details ? <Details details={details} /> : null}
      {action ? (
        <View style={styles.action}>
          <Button
            variant="outlined"
            size="small"
            label={action.label}
            onPress={action.onPress}
          />
        </View>
      ) : null}
      {children ? <View style={styles.children}>{children}</View> : null}
    </View>
  )
}

function Details({ details }: { details: StateDetails }) {
  const [open, setOpen] = useState(false)
  return (
    <>
      <Pressable
        style={({ pressed }) => pressed && pressedStyle}
        onPress={() => setOpen(!open)}
        hitSlop={8}
        accessibilityRole="button"
        accessibilityState={{ expanded: open }}
      >
        <Text style={styles.detailsToggle}>
          {open ? details.hideLabel : details.showLabel}
        </Text>
      </Pressable>
      {open ? (
        <Text style={styles.details} selectable>
          {details.text}
        </Text>
      ) : null}
    </>
  )
}

const styles = themedStyleSheet(() => ({
  children: {
    alignSelf: 'stretch',
    marginTop: spacing.md
  },
  state: {
    flex: 1,
    alignItems: 'center',
    justifyContent: 'center',
    padding: spacing.xl,
    gap: 6
  },
  title: {
    marginTop: spacing.xs,
    color: colors.textPrimary,
    fontSize: 15,
    fontWeight: '600',
    textAlign: 'center'
  },
  message: {
    maxWidth: 280,
    color: colors.textSecondary,
    fontSize: 13,
    lineHeight: 17,
    textAlign: 'center'
  },
  detailsToggle: {
    color: colors.textMuted,
    fontSize: typography.metaSize,
    fontWeight: '600',
    paddingVertical: 2
  },
  details: {
    maxWidth: 300,
    color: colors.textMuted,
    fontSize: 11,
    lineHeight: 15,
    fontFamily: typography.monoFamily,
    textAlign: 'center'
  },
  action: {
    marginTop: spacing.sm
  }
}))
