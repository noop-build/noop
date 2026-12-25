import { useFocusEffect, useRouter } from 'expo-router'
import { Gauge, RefreshCw } from 'lucide-react-native'
import { useCallback, useEffect, useMemo, useState } from 'react'
import { useQueries, type QueryObserverResult } from '@tanstack/react-query'
import { ActivityIndicator, Pressable, Text, View } from 'react-native'
import Animated, {
  FadeIn,
  useAnimatedStyle,
  useSharedValue,
  withTiming
} from 'react-native-reanimated'
import { usageBarFill } from '../accounts/usage/UsageBar'
import {
  getUsageBarState,
  getWindowResetLabel,
  type ProviderKey
} from '../accounts/usage/usage-selectors'
import type { AccountsSnapshot } from '../accounts/accounts-snapshot'
import { accountsSnapshotOptions } from '../accounts/accounts-snapshot-stream'
import { useOpenMobileAccounts } from '../accounts/use-open-mobile-accounts'
import { ClaudeIcon, OpenAIIcon } from '../components/AgentIcons'
import { NavBarButton } from '../components/nav-bar/NavBarButton'
import {
  selectConnectableHostProfiles,
  sortHostsByLastConnected
} from '../host-catalog/host-catalog-selection'
import { loadHostCatalog } from '../host-catalog/host-store'
import type { HostCatalogEntry, HostProfile } from '../host-catalog/host-profile'
import { useHostDisplay } from '../host-descriptors/use-host-display'
import { HOST_LIST_TARGET, NO_HOST_LIST_INPUT } from '../host-screen/host-list-queries'
import { useNow } from '../hooks/use-now'
import { useMobileTranslation } from '../i18n/use-mobile-translation'
import { useReducedMotionEnabled } from '@noop-ui/mobile/platform/use-reduced-motion'
import { hostObserverOptions } from '../query/host-query'
import { homeStatsQuery } from '../stats/home-stats-summary-read'
import { totalHomeStats, type HomeStatsRow } from '../stats/home-stats-total'
import { colors } from '@noop-ui/mobile/theme/theme'
import '@noop-ui/mobile/theme/themed-styles'
import { useMobileColorScheme } from '../theme/use-mobile-color-scheme'
import { formatTimeAgo } from '../worktree/agent-row-display'
import { homeListStyles } from '../home/home-list-styles'
import { MobileHomeSectionHeading } from '../home/MobileHomeSectionHeading'
import { MobileHomeStats } from '../home/MobileHomeStats'
import { HOME_EASE_OUT } from '../home/tabs/home-tabs'
import { selectHomeUsageSections, type HomeUsageCard } from '../home/tabs/home-usage-cards'
import { MobileHomeHostPill, useHomeTabHost } from '../home/tabs/MobileHomeHostPill'
import { mobileHomeUsageStyles as styles } from '../home/tabs/mobile-home-usage-styles'
import { SettingsScreen } from './settings-screen-frame'
import { useFocusedSettingsHostClients } from './settings-host-client-connections'

const PROVIDER_TITLES: Record<ProviderKey, string> = { claude: 'Claude Code', codex: 'Codex' }

// The paired desktops with their live clients, usage totals and account snapshots. Home keeps the
// connections and the accounts stream; this screen only reads them while it shows.
function useUsageScreenData() {
  const [catalog, setCatalog] = useState<HostCatalogEntry[]>([])
  useFocusEffect(
    useCallback(() => {
      void loadHostCatalog()
        .then(setCatalog)
        .catch(() => undefined)
    }, [])
  )
  const hosts = useMemo(
    () => sortHostsByLastConnected(selectConnectableHostProfiles(catalog)),
    [catalog]
  )
  const hostIds = useMemo(() => hosts.map((host) => host.id), [hosts])
  const { clients } = useFocusedSettingsHostClients(hostIds)
  const clientsById = useMemo(
    () => new Map(clients.map((entry) => [entry.hostId, entry])),
    [clients]
  )
  const hostStates = useMemo(
    () => Object.fromEntries(clients.map((entry) => [entry.hostId, entry.state])),
    [clients]
  )
  const connectedHosts = useMemo(
    () => hosts.filter((host) => hostStates[host.id] === 'connected'),
    [hosts, hostStates]
  )
  const statsQueries = useMemo(
    () =>
      hosts.map((host) =>
        hostObserverOptions(
          homeStatsQuery,
          clientsById.get(host.id)?.client ?? null,
          host.id,
          HOST_LIST_TARGET,
          NO_HOST_LIST_INPUT
        )
      ),
    [hosts, clientsById]
  )
  const combineStats = useCallback(
    (results: QueryObserverResult<HomeStatsRow>[]) =>
      totalHomeStats(
        Object.fromEntries(hostIds.map((hostId, at) => [hostId, results[at]?.data])),
        hostIds
      ),
    [hostIds]
  )
  const stats = useQueries({ queries: statsQueries, combine: combineStats })
  const accountsQueries = useMemo(
    () => hostIds.map((hostId) => accountsSnapshotOptions(hostId)),
    [hostIds]
  )
  // Usage is live: only a snapshot from this connection shows, never a stored or disconnected one.
  const combineAccounts = useCallback(
    (results: QueryObserverResult<AccountsSnapshot | null>[]) => {
      const byHost: Record<string, AccountsSnapshot | null> = {}
      hostIds.forEach((hostId, at) => {
        const result = results[at]
        const entry = clientsById.get(hostId)
        const connectedAt = entry?.client.getLastConnectedAt() ?? null
        if (
          result?.data !== undefined &&
          entry?.state === 'connected' &&
          connectedAt != null &&
          result.dataUpdatedAt >= connectedAt
        ) {
          byHost[hostId] = result.data
        }
      })
      return byHost
    },
    [hostIds, clientsById]
  )
  const accountsByHost = useQueries({ queries: accountsQueries, combine: combineAccounts })
  return { hosts, connectedHosts, hostStates, clientsById, stats, accountsByHost }
}

/** Usage, pushed from Settings: totals across every desktop, then agent account quota on one of them. */
export default function UsageScreen() {
  const t = useMobileTranslation()
  useMobileColorScheme()
  const router = useRouter()
  const openMobileAccounts = useOpenMobileAccounts()
  const data = useUsageScreenData()
  const { host, pick } = useHomeTabHost(data.hosts, data.connectedHosts)
  const client = host ? (data.clientsById.get(host.id)?.client ?? null) : null
  const connected = host != null && data.hostStates[host.id] === 'connected'
  const [refreshingHostId, setRefreshingHostId] = useState<string | null>(null)
  const snapshot = host ? data.accountsByHost[host.id] : undefined
  const refreshing = host != null && refreshingHostId === host.id

  // Why: the host pushes the refreshed usage over accounts.subscribe too, so the reply goes unread.
  const refresh = useCallback(async () => {
    if (!client || !host || refreshing) {
      return
    }
    setRefreshingHostId(host.id)
    try {
      await client.sendRequest('accounts.list', { refreshUsage: true })
    } catch {
      // A failed refresh leaves the streamed usage on screen.
    } finally {
      setRefreshingHostId((current) => (current === host.id ? null : current))
    }
  }, [client, host, refreshing])

  return (
    <SettingsScreen
      title={t('home.tabs.usage', 'Usage')}
      onBack={() => router.back()}
      trailing={
        host && snapshot !== null ? (
          <NavBarButton
            icon={RefreshCw}
            disabled={!connected || !client || refreshing}
            accessibilityLabel={t('home.usage.refresh', 'Refresh usage')}
            onPress={() => void refresh()}
          />
        ) : undefined
      }
    >
      {host ? (
        <MobileHomeHostPill
          hosts={data.hosts}
          host={host}
          state={data.hostStates[host.id]}
          pickerTitle={t('home.usage.showUsageFor', 'Show usage for')}
          onPick={pick}
        />
      ) : null}
      {data.stats ? <MobileHomeStats stats={data.stats} first /> : null}
      {host ? (
        <HostUsage
          host={host}
          connected={connected}
          snapshot={snapshot}
          first={!data.stats}
          onOpenAccounts={openMobileAccounts}
        />
      ) : (
        <UsageEmpty
          message={t('home.usage.pairDesktop', 'Pair a desktop to see agent account usage.')}
        />
      )}
    </SettingsScreen>
  )
}

function HostUsage(props: {
  host: HostProfile
  connected: boolean
  snapshot: AccountsSnapshot | null | undefined
  first: boolean
  onOpenAccounts: (hostId: string) => void
}) {
  const t = useMobileTranslation()
  useMobileColorScheme()
  const reducedMotion = useReducedMotionEnabled() === true
  const desktop = useHostDisplay(props.host).title
  // Why: the reset countdowns and "Updated" note only flip on minute boundaries.
  const now = useNow(60_000, props.connected)
  // The tab's first desktop appears in place; only a switch to another one fades in.
  const [initialHostId] = useState(props.host.id)

  if (!props.connected) {
    return (
      <UsageEmpty
        message={t('home.usage.connectDesktop', 'Connect {{desktop}} to see agent account usage.', {
          desktop
        })}
      />
    )
  }
  if (props.snapshot === null) {
    return (
      <UsageEmpty
        title={t('home.usage.unavailableTitle', 'Usage unavailable')}
        message={t('home.usage.unavailable', 'This desktop couldn’t report account usage.')}
      />
    )
  }
  if (props.snapshot === undefined) {
    return (
      <View style={styles.loading}>
        <ActivityIndicator size="small" color={colors.textSecondary} />
      </View>
    )
  }
  const sections = selectHomeUsageSections(props.snapshot)
  if (sections.length === 0) {
    return (
      <UsageEmpty
        message={t('home.usage.addAccounts', 'Add accounts from desktop Settings → Accounts.')}
      />
    )
  }
  return (
    <Animated.View
      key={props.host.id}
      entering={reducedMotion || props.host.id === initialHostId ? undefined : FadeIn.duration(180)}
    >
      {sections.map((section, index) => (
        <View key={section.provider}>
          <MobileHomeSectionHeading
            title={PROVIDER_TITLES[section.provider]}
            first={props.first && index === 0}
            aside={
              section.updatedAt == null
                ? undefined
                : now - section.updatedAt < 60_000
                  ? t('home.usage.updatedJustNow', 'Updated just now')
                  : t('home.usage.updatedAgo', 'Updated {{time}} ago', {
                      time: formatTimeAgo(section.updatedAt, now)
                    })
            }
          />
          <View style={homeListStyles.group}>
            {section.cards.map((card, cardIndex) => (
              <UsageCard
                key={card.accountId ?? 'default'}
                provider={section.provider}
                card={card}
                separated={cardIndex > 0}
                now={now}
                reducedMotion={reducedMotion}
                onPress={() => props.onOpenAccounts(props.host.id)}
              />
            ))}
          </View>
        </View>
      ))}
    </Animated.View>
  )
}

function UsageCard(props: {
  provider: ProviderKey
  card: HomeUsageCard
  separated: boolean
  now: number
  reducedMotion: boolean
  onPress: () => void
}) {
  const t = useMobileTranslation()
  useMobileColorScheme()
  const [pressed, setPressed] = useState(false)
  const { card } = props
  const title = card.email ?? t('accounts.screen.default', 'System default')
  const subtitle =
    card.email == null
      ? t('accounts.screen.agentLogin', "Use the agent's own login")
      : card.subtitle
  const windows: { key: 'session' | 'weekly'; label: string }[] = [
    { key: 'session', label: t('accounts.screen.sessionWindow', '5h') },
    { key: 'weekly', label: t('accounts.screen.weeklyWindow', '7d') }
  ]
  return (
    <Pressable
      accessibilityRole="button"
      accessibilityLabel={[title, subtitle, card.active ? t('home.usage.active', 'Active') : null]
        .filter(Boolean)
        .join(', ')}
      accessibilityHint={t('home.usage.openAccountsHint', 'Opens this desktop’s accounts')}
      onPressIn={() => setPressed(true)}
      onPressOut={() => setPressed(false)}
      onPress={props.onPress}
    >
      <Animated.View
        style={[
          styles.card,
          props.separated && styles.cardSeparated,
          pressed && styles.cardPressed,
          {
            transform: [{ scale: pressed && !props.reducedMotion ? 0.98 : 1 }],
            transitionProperty: ['transform', 'backgroundColor'],
            transitionDuration: 120
          }
        ]}
      >
        <View style={styles.head}>
          <View style={styles.tile}>
            {props.provider === 'claude' ? (
              <ClaudeIcon size={16} />
            ) : (
              <OpenAIIcon size={16} color={colors.textPrimary} />
            )}
          </View>
          <View style={styles.headText}>
            <Text style={styles.cardTitle} numberOfLines={1}>
              {title}
            </Text>
            {subtitle ? (
              <Text style={styles.cardSubtitle} numberOfLines={1}>
                {subtitle}
              </Text>
            ) : null}
          </View>
          {card.active ? (
            <View style={styles.badge}>
              <Text style={styles.badgeText}>{t('home.usage.active', 'Active')}</Text>
            </View>
          ) : null}
        </View>
        {card.metered
          ? windows.map((window) => (
              <UsageMeter
                key={window.key}
                label={window.label}
                card={card}
                windowKey={window.key}
                now={props.now}
                reducedMotion={props.reducedMotion}
              />
            ))
          : null}
      </Animated.View>
    </Pressable>
  )
}

function UsageMeter(props: {
  label: string
  card: HomeUsageCard
  windowKey: 'session' | 'weekly'
  now: number
  reducedMotion: boolean
}) {
  useMobileColorScheme()
  const usageWindow = props.card.limits?.[props.windowKey] ?? null
  const bar = getUsageBarState(props.card.limits, usageWindow, props.card.fetching)
  const { used, color } = usageBarFill(bar.usedPercent, bar.unavailable)
  const reset = getWindowResetLabel(usageWindow, props.now)
  const width = useSharedValue(props.reducedMotion ? (used ?? 0) : 0)

  useEffect(() => {
    width.value = props.reducedMotion
      ? (used ?? 0)
      : withTiming(used ?? 0, { duration: 450, easing: HOME_EASE_OUT })
  }, [props.reducedMotion, used, width])

  const fillStyle = useAnimatedStyle(() => ({ width: `${width.value}%` }))
  const value = bar.unavailable || used == null ? '—' : `${used}%`

  return (
    <>
      <View
        style={styles.meter}
        accessible
        accessibilityLabel={[props.label, value, reset].filter(Boolean).join(', ')}
      >
        <Text style={styles.meterLabel}>{props.label}</Text>
        <View style={styles.track}>
          <Animated.View style={[styles.fill, { backgroundColor: color }, fillStyle]} />
        </View>
        {bar.loading ? (
          <ActivityIndicator size="small" color={colors.textSecondary} style={styles.meterValue} />
        ) : (
          <Text style={styles.meterValue}>{value}</Text>
        )}
      </View>
      {reset ? (
        <Text style={styles.reset} numberOfLines={1}>
          {reset}
        </Text>
      ) : null}
    </>
  )
}

function UsageEmpty(props: { title?: string; message: string }) {
  const t = useMobileTranslation()
  useMobileColorScheme()
  return (
    <View style={styles.empty}>
      <Gauge size={28} color={colors.textMuted} />
      <Text style={styles.emptyTitle} accessibilityRole="header">
        {props.title ?? t('home.usage.emptyTitle', 'No usage yet')}
      </Text>
      <Text style={styles.emptyBody}>{props.message}</Text>
    </View>
  )
}
