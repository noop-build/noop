import { Check } from 'lucide-react-native'
import { useState } from 'react'
import { ActivityIndicator, Pressable, Text, View } from 'react-native'
import { BottomDrawer } from '../components/bottom-drawer/BottomDrawer'
import { TextField } from '../components/composer-input/TextField'
import { useMobileTranslation } from '../i18n/use-mobile-translation'
import { colors, radii, spacing, typography } from '../theme/mobile-theme'
import { themedStyleSheet } from '../theme/themed-styles'
import { useMobileColorScheme } from '../theme/use-mobile-color-scheme'
import { BotAvatar } from './BotAvatar'
import type { MobileBotHarness } from './bots-list-query'

const AVATAR_SIZE = 32

/** An optional name and a harness for a new bot on the desktop; `onCreate` rejects with the desktop's error. */
export function NewBotSheet(props: {
  visible: boolean
  harnesses: MobileBotHarness[]
  onCreate: (input: { name: string; harness: string }) => Promise<void>
  onClose: () => void
}) {
  // Each opening starts a fresh form; closing keeps it on screen while the drawer slides away.
  const [opening, setOpening] = useState(0)
  const [previousVisible, setPreviousVisible] = useState(props.visible)
  if (props.visible !== previousVisible) {
    setPreviousVisible(props.visible)
    if (props.visible) {
      setOpening((count) => count + 1)
    }
  }
  return (
    <BottomDrawer visible={props.visible} onClose={props.onClose}>
      <NewBotForm key={opening} harnesses={props.harnesses} onCreate={props.onCreate} />
    </BottomDrawer>
  )
}

function NewBotForm(props: {
  harnesses: MobileBotHarness[]
  onCreate: (input: { name: string; harness: string }) => Promise<void>
}) {
  const t = useMobileTranslation()
  useMobileColorScheme()
  const [name, setName] = useState('')
  const [picked, setPicked] = useState<string | null>(null)
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState<string | null>(null)
  // The first harness is preselected and the name is optional (the desktop names an unnamed
  // bot), so a bot can be created without typing anything.
  const harness = picked ?? props.harnesses[0]?.id ?? null
  const canCreate = harness !== null && !busy

  const create = async () => {
    if (!canCreate || !harness) {
      return
    }
    setBusy(true)
    setError(null)
    try {
      await props.onCreate({ name: name.trim(), harness })
    } catch (caught) {
      setError(caught instanceof Error ? caught.message : String(caught))
      setBusy(false)
    }
  }

  return (
    <View style={styles.body}>
      {/* Create sits in the header so the keyboard never covers it. */}
      <View style={styles.header}>
        <Text style={styles.title} accessibilityRole="header">
          {t('home.bots.newBot.title', 'New bot')}
        </Text>
        <Pressable
          accessibilityRole="button"
          accessibilityState={{ disabled: !canCreate, busy }}
          disabled={!canCreate}
          hitSlop={8}
          style={({ pressed }) => [styles.create, !canCreate && styles.createDisabled, pressed && styles.createPressed]}
          onPress={() => void create()}
        >
          {busy ? (
            <ActivityIndicator size="small" color={colors.bgBase} />
          ) : (
            <Text style={styles.createLabel}>{t('home.bots.newBot.create', 'Create')}</Text>
          )}
        </Pressable>
      </View>
      <TextField
        value={name}
        onChangeText={setName}
        placeholder={t('home.bots.newBot.namePlaceholder', 'New bot')}
        autoCorrect={false}
        returnKeyType="done"
        editable={!busy}
      />
      {error ? <Text style={styles.error}>{error}</Text> : null}
      <Text style={styles.label}>{t('home.bots.newBot.harnessLabel', 'Agent')}</Text>
      {props.harnesses.length === 0 ? (
        <Text style={styles.note}>
          {t('home.bots.newBot.noHarnesses', 'No agents found on your Desktop. Set one up in Noop on your computer.')}
        </Text>
      ) : (
        <View style={styles.harnesses}>
          {props.harnesses.map((choice) => {
            const selected = choice.id === harness
            return (
              <Pressable
                key={choice.id}
                accessibilityRole="radio"
                accessibilityState={{ selected, disabled: busy }}
                accessibilityLabel={choice.label}
                disabled={busy}
                style={({ pressed }) => [styles.harnessRow, pressed && styles.pressed]}
                onPress={() => setPicked(choice.id)}
              >
                <BotAvatar harness={choice.id} palette="graphite" name={choice.label} size={AVATAR_SIZE} />
                <Text style={styles.harnessLabel} numberOfLines={1}>
                  {choice.label}
                </Text>
                {selected ? <Check size={18} color={colors.accentBlue} strokeWidth={2.4} /> : null}
              </Pressable>
            )
          })}
        </View>
      )}
    </View>
  )
}

const styles = themedStyleSheet(() => ({
  body: { gap: spacing.sm },
  header: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    paddingLeft: spacing.xs,
    paddingBottom: spacing.xs
  },
  title: { fontSize: 17, fontWeight: '600', color: colors.textPrimary },
  create: {
    minWidth: 76,
    minHeight: 36,
    paddingHorizontal: spacing.lg,
    borderRadius: 18,
    alignItems: 'center',
    justifyContent: 'center',
    backgroundColor: colors.textPrimary
  },
  createDisabled: { opacity: 0.35 },
  createPressed: { opacity: 0.8 },
  createLabel: { fontSize: 15, fontWeight: '600', color: colors.bgBase },
  label: {
    fontSize: typography.metaSize,
    fontWeight: '600',
    color: colors.textSecondary,
    paddingHorizontal: spacing.xs,
    marginTop: spacing.sm
  },
  note: {
    fontSize: typography.metaSize,
    color: colors.textSecondary,
    paddingHorizontal: spacing.xs
  },
  harnesses: { gap: 2 },
  harnessRow: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: spacing.md,
    minHeight: 48,
    paddingHorizontal: spacing.xs,
    borderRadius: radii.control
  },
  pressed: { backgroundColor: colors.bgRaised },
  harnessLabel: { flex: 1, fontSize: 16, color: colors.textPrimary },
  error: {
    color: colors.statusRed,
    fontSize: typography.metaSize,
    paddingHorizontal: spacing.xs
  }
}))
