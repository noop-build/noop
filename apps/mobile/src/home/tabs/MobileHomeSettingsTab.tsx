import { useRouter } from 'expo-router'
import { Linking, ScrollView } from 'react-native'
import { useMobileTranslation } from '../../i18n/use-mobile-translation'
import { useContentColumnStyle } from '../../layout/content-column'
import { PendingCredentialCleanupCard } from '../../settings/pending-credential-cleanup-card'
import { SettingsAppUpdateSection } from '../../settings/settings-app-update-section'
import { SettingsMenuSections } from '../../settings/settings-menu-screen'
import { SettingsRemoteSection } from '../../settings/settings-remote-section'
import { spacing } from '@noop-ui/mobile/theme/theme'
import { themedStyleSheet } from '@noop-ui/mobile/theme/themed-styles'
import type { MobileHomeData } from '../use-mobile-home-data'
import { MobileHomeTabHeader } from './MobileHomeTabHeader'

/** The Settings menu as Home's last tab: the paired desktops (Remote), then rows pushing settings screens. */
export function MobileHomeSettingsTab(props: { data: MobileHomeData; bottomInset: number }) {
  const t = useMobileTranslation()
  const router = useRouter()
  const columnStyle = useContentColumnStyle()
  return (
    <>
      <MobileHomeTabHeader title={t('common.settings', 'Settings')} />
      <ScrollView
        contentContainerStyle={[styles.content, { paddingBottom: props.bottomInset }, columnStyle]}
        showsVerticalScrollIndicator={false}
      >
        <SettingsMenuSections
          push={(route) => router.push(route)}
          openExternal={(url) => Linking.openURL(url)}
          leading={props.data.hostCatalogLoaded ? <SettingsRemoteSection data={props.data} /> : null}
        >
          <SettingsAppUpdateSection />
          <PendingCredentialCleanupCard />
        </SettingsMenuSections>
      </ScrollView>
    </>
  )
}

const styles = themedStyleSheet(() => ({
  content: { paddingHorizontal: spacing.lg, paddingTop: spacing.sm }
}))
