import { useFocusEffect } from 'expo-router'
import { useCallback, useState } from 'react'
import { BackHandler, View } from 'react-native'
import { SafeAreaView, useSafeAreaInsets } from 'react-native-safe-area-context'
import { useMobileTranslation } from '../i18n/use-mobile-translation'
import { useOpenMobileAutomations } from '../automations/use-open-mobile-automations'
import { colors, spacing } from '@noop-ui/mobile/theme/theme'
import { themedStyleSheet } from '@noop-ui/mobile/theme/themed-styles'
import { useMobileColorScheme } from '../theme/use-mobile-color-scheme'
import { useMobileHomeData } from './use-mobile-home-data'
import { useMobileHomeBots } from './use-mobile-home-bots'
import { useHomeSparePage } from './use-home-spare-page'
import { HOME_TABS, type HomeTabId } from './tabs/home-tabs'
import { MobileHomeAutomationsTab } from './tabs/MobileHomeAutomationsTab'
import { MobileHomeBotsTab } from './tabs/MobileHomeBotsTab'
import { MobileHomeFab } from './tabs/MobileHomeFab'
import { MobileHomeSettingsTab } from './tabs/MobileHomeSettingsTab'
import { MobileHomeTabBar } from './tabs/MobileHomeTabBar'

// The floating button's height plus its gap above the tab bar.
const FAB_CLEARANCE = 56 + spacing.lg

export function MobileHomeScreen() {
  const t = useMobileTranslation()
  useMobileColorScheme()
  const data = useMobileHomeData()
  useHomeSparePage(data.hostCatalogLoaded ? data.sortedHosts.map((host) => host.id) : [])
  const insets = useSafeAreaInsets()
  const openMobileAutomations = useOpenMobileAutomations()
  const [tab, setTab] = useState<HomeTabId>('bots')
  // A tab mounts on first visit and then stays mounted, keeping its scroll and data.
  const [visitedTabs, setVisitedTabs] = useState<ReadonlySet<HomeTabId>>(() => new Set(['bots']))
  const [automationsHostId, setAutomationsHostId] = useState<string | null>(null)
  const [tabBarHeight, setTabBarHeight] = useState(0)
  const botsActive = data.homeFocused && tab === 'bots'
  const bots = useMobileHomeBots(data, botsActive)

  const selectTab = useCallback((next: HomeTabId) => {
    setTab(next)
    setVisitedTabs((visited) => (visited.has(next) ? visited : new Set([...visited, next])))
  }, [])

  // Android Back from another tab returns to Bots before it leaves the app.
  useFocusEffect(
    useCallback(() => {
      if (tab === 'bots') {
        return undefined
      }
      const subscription = BackHandler.addEventListener('hardwareBackPress', () => {
        selectTab('bots')
        return true
      })
      return () => subscription.remove()
    }, [selectTab, tab])
  )

  const openRemote = useCallback(() => selectTab('settings'), [selectTab])

  const automationsHostConnected =
    automationsHostId != null && data.hostStates[automationsHostId] === 'connected'
  const fab =
    tab === 'automations' && automationsHostId && automationsHostConnected
      ? {
          label: t('home.automationsTab.newAutomation', 'New automation'),
          onPress: () => openMobileAutomations(automationsHostId, { create: true })
        }
      : null
  // The floating button covers the last row unless the list can scroll past it.
  const contentBottom = spacing.xl + (fab ? FAB_CLEARANCE : 0)

  return (
    <SafeAreaView style={styles.container} edges={['top']}>
      <View style={styles.fill}>
        {HOME_TABS.map((id) =>
          visitedTabs.has(id) ? (
            <View key={id} style={id === tab ? styles.fill : styles.hidden}>
              {id === 'bots' ? (
                <MobileHomeBotsTab
                  data={data}
                  bots={bots}
                  active={botsActive}
                  bottomInset={contentBottom}
                  onOpenRemote={openRemote}
                />
              ) : id === 'automations' ? (
                <MobileHomeAutomationsTab
                  hosts={data.sortedHosts}
                  connectedHosts={data.connectedHosts}
                  hostStates={data.hostStates}
                  bottomInset={contentBottom}
                  onOpenAutomations={(hostId) => openMobileAutomations(hostId)}
                  onHostChange={setAutomationsHostId}
                />
              ) : (
                <MobileHomeSettingsTab data={data} bottomInset={contentBottom} />
              )}
            </View>
          ) : null
        )}
      </View>
      <MobileHomeFab
        visible={fab != null}
        accessibilityLabel={fab?.label ?? ''}
        bottom={tabBarHeight + spacing.lg}
        onPress={() => fab?.onPress()}
      />
      <View onLayout={(event) => setTabBarHeight(event.nativeEvent.layout.height)}>
        <MobileHomeTabBar
          tabs={HOME_TABS}
          active={tab}
          bottomInset={insets.bottom}
          botsBadge={bots.needsYouCount}
          onSelect={selectTab}
        />
      </View>
    </SafeAreaView>
  )
}

const styles = themedStyleSheet(() => ({
  container: { flex: 1, backgroundColor: colors.bgBase },
  fill: { flex: 1 },
  hidden: { display: 'none' }
}))
