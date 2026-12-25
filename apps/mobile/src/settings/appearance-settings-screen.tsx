import { useState } from 'react'
import { View } from 'react-native'
import { useRouter } from 'expo-router'
import { ColorPicker, ColorSwatch } from '@noop-ui/mobile/ColorPicker'
import { LIST_LEADING_INSET, ListRow } from '@noop-ui/mobile/list/ListGroup'
import { Sheet } from '@noop-ui/mobile/sheet/Sheet'
import { blueAccent, coralAccent, spacing } from '@noop-ui/mobile/theme/theme'
import { themedStyleSheet } from '@noop-ui/mobile/theme/themed-styles'
import { SheetHeader } from '../components/nav-bar/SheetHeader'
import { useMobileColorScheme } from '../theme/use-mobile-color-scheme'
import {
  setMobileAccentPreference,
  setMobileAppearancePreference,
  useMobileAccentPreference,
  useMobileAppearancePreference,
  type MobileAccentPreference,
  type MobileAppearancePreference
} from '../theme/mobile-appearance'
import type { Translate } from '../i18n/mobile-i18n'
import { useMobileTranslation } from '../i18n/use-mobile-translation'
import { SettingsNote, SettingsScreen, SettingsSection } from './settings-screen-frame'
import { UiLanguageSettingsSection } from './ui-language-settings-section'

function appearanceOptions(t: Translate): { value: MobileAppearancePreference; label: string }[] {
  return [
    { value: 'system', label: t('settings.appearance.theme.system', 'System') },
    { value: 'light', label: t('settings.appearance.theme.light', 'Light') },
    { value: 'dark', label: t('settings.appearance.theme.dark', 'Dark') }
  ]
}

function accentOptions(t: Translate): { value: 'blue' | 'coral'; label: string }[] {
  return [
    { value: 'blue', label: t('settings.appearance.accent.blue', 'Blue') },
    { value: 'coral', label: t('settings.appearance.accent.coral', 'Coral') }
  ]
}

const accentPresets = { blue: blueAccent, coral: coralAccent }

function isCustomAccent(accent: MobileAccentPreference): accent is `#${string}` {
  return accent !== 'blue' && accent !== 'coral'
}

export default function AppearanceSettingsScreen() {
  const base = useMobileColorScheme()
  const t = useMobileTranslation()
  const router = useRouter()
  const preference = useMobileAppearancePreference()
  const accent = useMobileAccentPreference()
  const [customOpen, setCustomOpen] = useState(false)
  const custom = isCustomAccent(accent)
  // The picker starts at the exact picked color, or at the current preset's fill in this base.
  const pickerValue = custom ? accent : accentPresets[accent][base].accent
  const customLabel = t('settings.appearance.accent.custom', 'Custom')

  return (
    <SettingsScreen
      title={t('settings.appearance.title', 'Appearance')}
      onBack={() => router.back()}
      overlays={
        <Sheet visible={customOpen} onClose={() => setCustomOpen(false)}>
          <SheetHeader title={customLabel} />
          <View style={styles.customBody}>
            <ColorPicker
              value={pickerValue}
              onChange={(hex) => {
                void setMobileAccentPreference(hex as `#${string}`).catch(() => {})
              }}
              areaLabel={t('settings.appearance.accent.area', 'Saturation and brightness')}
              hueLabel={t('settings.appearance.accent.hue', 'Hue')}
              hexLabel={t('settings.appearance.accent.hex', 'Hex color')}
            />
            <SettingsNote>
              {t(
                'settings.appearance.accent.customDescription',
                'Noop may adjust the shade so text stays readable in light and dark.'
              )}
            </SettingsNote>
          </View>
        </Sheet>
      }
    >
      <SettingsSection
        first
        radioGroup
        title={t('settings.appearance.theme.heading', 'THEME')}
        footer={t(
          'settings.appearance.theme.description',
          'System follows this device’s light or dark setting.'
        )}
      >
        {appearanceOptions(t).map(({ value, label }) => (
          <ListRow
            key={value}
            title={label}
            selected={preference === value}
            onPress={() => {
              void setMobileAppearancePreference(value).catch(() => {})
            }}
          />
        ))}
      </SettingsSection>

      <SettingsSection
        radioGroup
        separatorInset={LIST_LEADING_INSET}
        title={t('settings.appearance.accent.heading', 'ACCENT')}
      >
        {accentOptions(t).map(({ value, label }) => (
          <ListRow
            key={value}
            title={label}
            leading={<ColorSwatch color={accentPresets[value][base].accent} />}
            selected={accent === value}
            onPress={() => {
              void setMobileAccentPreference(value).catch(() => {})
            }}
          />
        ))}
        <ListRow
          key="custom"
          title={customLabel}
          leading={<ColorSwatch color={custom ? accent : null} />}
          selected={custom}
          onPress={() => setCustomOpen(true)}
        />
      </SettingsSection>

      <UiLanguageSettingsSection />
    </SettingsScreen>
  )
}

const styles = themedStyleSheet(() => ({
  customBody: { gap: spacing.md, paddingBottom: spacing.lg }
}))
