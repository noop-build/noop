import { View, Text } from 'react-native'
import { Button } from './Button'
import { colors, spacing, typography } from './theme/theme'
import { themedStyleSheet } from './theme/themed-styles'
import { useTheme } from './theme/use-theme'
import { Sheet } from './sheet/Sheet'

type ContentProps = {
  title: string
  message?: string
  confirmLabel: string
  /** `null` drops the Cancel button, for a notice that only needs acknowledging. */
  cancelLabel: string | null
  destructive?: boolean
  /** Optional for a notice, whose one button only dismisses. */
  onConfirm?: () => void
  onCancel: () => void
}

type Props = ContentProps & { visible: boolean }

export function ConfirmDialog({ visible, ...content }: Props) {
  return (
    <Sheet visible={visible} onClose={content.onCancel}>
      <ConfirmDialogContent {...content} />
    </Sheet>
  )
}

export function ConfirmDialogContent({
  title,
  message,
  confirmLabel,
  cancelLabel,
  destructive = false,
  onConfirm,
  onCancel
}: ContentProps) {
  useTheme()
  return (
    <>
      <View style={styles.content}>
        <Text style={styles.title}>{title}</Text>
        {message ? <Text style={styles.message}>{message}</Text> : null}
      </View>
      <View style={styles.buttons}>
        {cancelLabel === null ? null : (
          <View style={styles.button}>
            <Button variant="secondary" size="medium" label={cancelLabel} onPress={onCancel} />
          </View>
        )}
        <View style={styles.button}>
          <Button
            variant={destructive ? 'danger' : 'primary'}
            size="medium"
            label={confirmLabel}
            onPress={() => {
              onConfirm?.()
              onCancel()
            }}
          />
        </View>
      </View>
    </>
  )
}

const styles = themedStyleSheet(() => ({
  content: {
    paddingBottom: spacing.lg
  },
  title: {
    fontSize: 16,
    fontWeight: '700',
    color: colors.textPrimary
  },
  message: {
    fontSize: typography.bodySize,
    color: colors.textSecondary,
    marginTop: spacing.xs,
    lineHeight: 20
  },
  buttons: {
    flexDirection: 'row',
    gap: spacing.sm
  },
  button: {
    flex: 1
  }
}))
