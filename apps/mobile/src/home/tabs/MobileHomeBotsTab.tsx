import { Plus, Search } from 'lucide-react-native'
import { memo, useCallback, useState } from 'react'
import {
  ActivityIndicator,
  Alert,
  FlatList,
  Pressable,
  RefreshControl,
  ScrollView,
  Text,
  View
} from 'react-native'
import {
  structuredAgentSessionPaneKey,
  structuredAgentSessionTabId
} from '../../../vendor/orca/shared/agent-session/view/structured-agent-session-projection'
import { mobileTuiAgentLabel } from '../../agents/mobile-tui-agents'
import { BotAvatar } from '../../bots/BotAvatar'
import { createBot, startBotChat, type MobileBot } from '../../bots/bots-list-query'
import { NewBotSheet } from '../../bots/NewBotSheet'
import { SearchField } from '@noop-ui/mobile/text-field/SearchField'
import { useNow } from '../../hooks/use-now'
import { getUiIntlLocale } from '../../i18n/ui-intl-locale'
import { useMobileTranslation } from '../../i18n/use-mobile-translation'
import { useContentColumnStyle } from '../../layout/content-column'
import { randomV4Uuid } from '../../platform/random-v4-uuid'
import { useOpenHostStackRoute } from '../../navigation/use-open-host-stack-route'
import { mobileSessionRouteTarget } from '../../session/mobile-session-route'
import type { HostProfile } from '../../host-catalog/host-profile'
import { useHostDisplay } from '../../host-descriptors/use-host-display'
import { colors, radii, spacing } from '@noop-ui/mobile/theme/theme'
import { themedStyleSheet } from '@noop-ui/mobile/theme/themed-styles'
import { useMobileColorScheme } from '../../theme/use-mobile-color-scheme'
import type { MobileHomeBotRow, useMobileHomeBots } from '../use-mobile-home-bots'
import type { MobileHomeData } from '../use-mobile-home-data'
import { DesktopConnectAnimation } from './DesktopConnectAnimation'
import { MobileHomeTabHeader } from './MobileHomeTabHeader'
import { BotsGlyph } from './MobileHomeTabBar'

const AVATAR_SIZE = 40
const AVATAR_GAP = 12

// The desktop names a bot's chat by its thread id, the structured session the session screen opens natively.
function botChatPaneKey(threadId: string): string {
  return structuredAgentSessionPaneKey(structuredAgentSessionTabId(threadId), threadId)
}

// Clock time for today, else a short date.
function botTimeLabel(iso: string, now: number): string {
  const at = new Date(iso)
  if (Number.isNaN(at.getTime())) {
    return ''
  }
  const today = new Date(now).toDateString() === at.toDateString()
  return today
    ? at.toLocaleTimeString(getUiIntlLocale(), { hour: 'numeric', minute: '2-digit' })
    : at.toLocaleDateString(getUiIntlLocale(), { month: 'short', day: 'numeric' })
}

/** All Bots: every connected desktop's bots as a messages list; a tap continues the bot's chat. */
export function MobileHomeBotsTab(props: {
  data: MobileHomeData
  bots: ReturnType<typeof useMobileHomeBots>
  active: boolean
  bottomInset: number
  onOpenRemote: () => void
}) {
  const t = useMobileTranslation()
  useMobileColorScheme()
  const columnStyle = useContentColumnStyle()
  // Not the host-document path (openInHostDocument): only a web-shell host page reads its `open`
  // param, and the native host screen would stay on its workspace list.
  const openHostStackRoute = useOpenHostStackRoute()
  const { data, bots } = props
  const [refreshing, setRefreshing] = useState(false)
  const [startingBotId, setStartingBotId] = useState<string | null>(null)
  const [searching, setSearching] = useState(false)
  const [query, setQuery] = useState('')
  const [newBotOpen, setNewBotOpen] = useState(false)
  const now = useNow(30_000, props.active)
  const showDesktop = data.connectedHosts.length > 1
  const hostsById = new Map(data.sortedHosts.map((host) => [host.id, host]))

  const refresh = useCallback(() => {
    setRefreshing(true)
    void bots.refresh().finally(() => setRefreshing(false))
  }, [bots])

  const { allClients } = data
  const open = useCallback(
    async (row: { hostId: string; bot: Pick<MobileBot, 'botId' | 'name' | 'chat'> }) => {
      const { hostId, bot } = row
      let chat = bot.chat
      if (!chat) {
        const client = allClients.find((entry) => entry.hostId === hostId)?.client
        if (!client) {
          return
        }
        setStartingBotId(bot.botId)
        try {
          chat = await startBotChat(client, bot.botId, randomV4Uuid())
        } catch (error) {
          Alert.alert(
            t('home.bots.startFailed', 'Couldn’t start a chat with {{name}}', { name: bot.name }),
            error instanceof Error ? error.message : undefined
          )
          return
        } finally {
          setStartingBotId(null)
        }
      }
      openHostStackRoute(
        hostId,
        mobileSessionRouteTarget({
          hostId,
          worktreeId: chat.worktreeId,
          name: bot.name,
          paneKey: botChatPaneKey(chat.tabId),
          // All Bots spans desktops, so Back returns here rather than to one desktop's list.
          standalone: true,
          botId: bot.botId
        })
      )
    },
    [allClients, openHostStackRoute, t]
  )

  const { createTarget } = bots
  const createNewBot = useCallback(
    async (input: { name: string; harness: string }) => {
      if (!createTarget) {
        throw new Error(t('home.bots.newBot.noDesktop', 'No Desktop is connected.'))
      }
      const created = await createBot(createTarget.client, input, randomV4Uuid())
      setNewBotOpen(false)
      void bots.refresh()
      await open({ hostId: createTarget.hostId, bot: { ...created, chat: null } })
    },
    [bots, createTarget, open, t]
  )

  const connected = data.connectedHosts.length > 0
  const listed = connected && bots.loaded
  const newBotButton = connected ? (
    <Pressable
      accessibilityRole="button"
      accessibilityLabel={t('home.bots.newBot.open', 'New bot')}
      hitSlop={8}
      style={({ pressed }) => [styles.headerButton, pressed && styles.linkPressed]}
      onPress={() => setNewBotOpen(true)}
    >
      <Plus size={23} color={colors.textPrimary} />
    </Pressable>
  ) : null
  const searchButton = listed ? (
    <Pressable
      accessibilityRole="button"
      accessibilityLabel={t('home.bots.search', 'Search bots')}
      hitSlop={8}
      style={({ pressed }) => [styles.headerButton, pressed && styles.linkPressed]}
      onPress={() => {
        setSearching((open) => !open)
        setQuery('')
      }}
    >
      <Search size={21} color={colors.textPrimary} />
    </Pressable>
  ) : null
  const header = (
    <>
      <MobileHomeTabHeader
        title={t('home.bots.title', 'All Bots')}
        trailing={
          connected ? (
            <View style={styles.headerActions}>
              {searchButton}
              {newBotButton}
            </View>
          ) : undefined
        }
      />
      {listed && searching ? (
        <SearchField
          clearLabel={t('components.searchField.clearSearch', 'Clear search')}
          value={query}
          onChangeText={setQuery}
          placeholder={t('home.bots.searchPlaceholder', 'Search bots')}
          autoFocus
          style={styles.search}
        />
      ) : null}
      <NewBotSheet
        visible={newBotOpen}
        harnesses={createTarget?.harnesses ?? []}
        onCreate={createNewBot}
        onClose={() => setNewBotOpen(false)}
      />
    </>
  )
  const remoteButton = (label: string) => (
    <Pressable
      accessibilityRole="button"
      style={({ pressed }) => [styles.cta, pressed && styles.ctaPressed]}
      onPress={props.onOpenRemote}
    >
      <Text style={styles.ctaLabel}>{label}</Text>
    </Pressable>
  )
  const needle = query.trim().toLowerCase()
  const rows = needle
    ? bots.rows.filter((row) => row.bot.name.toLowerCase().includes(needle))
    : bots.rows
  if (!data.hostCatalogLoaded) {
    return header
  }
  const needsPairing =
    data.hostCatalog.length === 0 ||
    data.sortedHostCatalog.every((host) => data.hostConnections[host.id]?.pairingRejected)
  if (needsPairing) {
    return (
      <>
        {header}
        <BotsEmpty
          art={<DesktopConnectAnimation variant="pair" />}
          title={t('home.bots.pairTitle', 'Pair with your Desktop')}
          body={t(
            'home.bots.pairBody',
            'On your computer, open Noop → Settings → Mobile, then scan the QR code.'
          )}
          columnStyle={columnStyle}
        >
          {remoteButton(t('home.bots.pairAction', 'Pair a Desktop'))}
        </BotsEmpty>
      </>
    )
  }
  if (!connected) {
    return (
      <>
        {header}
        <BotsEmpty
          art={<DesktopConnectAnimation variant="reconnect" />}
          title={t('home.bots.offline', 'Desktop is offline')}
          body={t(
            'home.bots.unreachableBody',
            'Open Noop on your computer and it reconnects on its own.'
          )}
          columnStyle={columnStyle}
        >
          {remoteButton(t('home.bots.openRemote', 'Connection settings'))}
        </BotsEmpty>
      </>
    )
  }
  if (!bots.loaded) {
    return (
      <>
        {header}
        {bots.error ? (
          <BotsEmpty
            art={<BotsGlyph size={40} tint={colors.textMuted} />}
            title={t('home.bots.loadFailed', 'Couldn’t load bots')}
            body={bots.error.message}
            columnStyle={columnStyle}
          />
        ) : (
          <View style={styles.loading}>
            <ActivityIndicator size="small" color={colors.textSecondary} />
          </View>
        )}
      </>
    )
  }
  return (
    <>
      {header}
      <FlatList
        data={rows}
        keyExtractor={(row) => `${row.hostId}:${row.bot.botId}`}
        contentContainerStyle={[
          { paddingBottom: props.bottomInset },
          rows.length === 0 && styles.fill,
          columnStyle
        ]}
        refreshControl={
          <RefreshControl
            refreshing={refreshing}
            onRefresh={refresh}
            tintColor={colors.textSecondary}
          />
        }
        ListEmptyComponent={
          // A search with no match shows an empty list, not the first-bot splash.
          bots.rows.length === 0 ? (
            <BotsEmpty
              art={<BotsGlyph size={40} tint={colors.textMuted} />}
              title={t('home.bots.firstBotTitle', 'Start your first bot')}
              body={t(
                'home.bots.firstBotBody',
                'Give it a name, pick an agent, and chat with it from here.'
              )}
              columnStyle={null}
            >
              <Pressable
                accessibilityRole="button"
                style={({ pressed }) => [styles.cta, pressed && styles.ctaPressed]}
                onPress={() => setNewBotOpen(true)}
              >
                <Text style={styles.ctaLabel}>{t('home.bots.firstBotStart', 'Start')}</Text>
              </Pressable>
            </BotsEmpty>
          ) : undefined
        }
        renderItem={({ item }) => (
          <BotRow
            row={item}
            host={showDesktop ? hostsById.get(item.hostId) : undefined}
            now={now}
            starting={startingBotId === item.bot.botId}
            onPress={open}
          />
        )}
      />
    </>
  )
}

const BotRow = memo(function BotRow(props: {
  row: MobileHomeBotRow
  host: HostProfile | undefined
  now: number
  starting: boolean
  onPress: (row: MobileHomeBotRow) => void
}) {
  const t = useMobileTranslation()
  useMobileColorScheme()
  const { bot } = props.row
  // The avatar shows the harness, so its name is only read out, not drawn.
  const harness = mobileTuiAgentLabel(bot.harness)
  const status = bot.needsYou
    ? { label: t('home.bots.needsYou', 'Needs you'), style: styles.statusNeedsYou, detail: bot.needsYou }
    : bot.running
      ? { label: t('home.bots.working', 'Working'), style: styles.statusWorking, detail: bot.preview }
      : bot.chat && bot.preview
        ? { label: t('home.bots.done', 'Done'), style: styles.statusDone, detail: bot.preview }
        : null
  const time = status ? botTimeLabel(bot.latestAt, props.now) : ''
  const badged = bot.unread || bot.needsYou !== null
  return (
    <Pressable
      accessibilityRole="button"
      accessibilityLabel={[
        bot.name,
        harness,
        status?.label ?? t('home.bots.noMessages', 'No messages yet'),
        status?.detail,
        bot.unread ? t('home.bots.unread', 'Unread') : null,
        time
      ]
        .filter(Boolean)
        .join(', ')}
      accessibilityState={{ busy: props.starting }}
      disabled={props.starting}
      style={({ pressed }) => [styles.row, pressed && styles.rowPressed]}
      onPress={() => props.onPress(props.row)}
    >
      <BotAvatar harness={bot.harness} palette={bot.palette} name={bot.name} size={AVATAR_SIZE} />
      <View style={styles.text}>
        <View style={styles.lineRow}>
          <Text style={styles.titleLine} numberOfLines={1}>
            <Text style={styles.name}>{bot.name}</Text>
            {props.host ? <DesktopName host={props.host} /> : null}
          </Text>
          {props.starting ? (
            <ActivityIndicator size="small" color={colors.textMuted} style={styles.starting} />
          ) : (
            <Text style={styles.time}>{time}</Text>
          )}
        </View>
        <View style={styles.lineRow}>
          <View style={styles.statusLine}>
            {bot.needsYou ? <View style={styles.amberDot} /> : null}
            <Text style={styles.secondary} numberOfLines={1}>
              {status ? (
                <>
                  <Text style={status.style}>{status.label}</Text>
                  {status.detail ? ` · ${status.detail}` : ''}
                </>
              ) : (
                <Text style={styles.muted}>{t('home.bots.noMessages', 'No messages yet')}</Text>
              )}
            </Text>
          </View>
          {badged ? <View style={styles.unreadDot} /> : null}
        </View>
      </View>
    </Pressable>
  )
})

function DesktopName(props: { host: HostProfile }) {
  const title = useHostDisplay(props.host).title
  return <Text style={styles.harness}> · {title}</Text>
}

/** A full-page splash: art, a title, a line, then its actions. */
function BotsEmpty(props: {
  art: React.ReactNode
  title: string
  body?: string
  columnStyle: ReturnType<typeof useContentColumnStyle>
  children?: React.ReactNode
}) {
  useMobileColorScheme()
  return (
    <ScrollView contentContainerStyle={[styles.empty, props.columnStyle]}>
      {props.art}
      <Text style={styles.emptyTitle} accessibilityRole="header">
        {props.title}
      </Text>
      {props.body ? <Text style={styles.emptyBody}>{props.body}</Text> : null}
      {props.children}
    </ScrollView>
  )
}

const styles = themedStyleSheet(() => ({
  fill: { flexGrow: 1 },
  loading: { alignItems: 'center', paddingVertical: spacing.xl, marginTop: 32 },
  headerActions: { flexDirection: 'row', alignItems: 'center' },
  headerButton: { width: 44, height: 44, alignItems: 'center', justifyContent: 'center' },
  search: { marginHorizontal: spacing.lg, marginBottom: spacing.sm },
  row: {
    flexDirection: 'row',
    alignItems: 'center',
    minHeight: 60,
    paddingHorizontal: spacing.lg,
    paddingVertical: 8,
    gap: AVATAR_GAP
  },
  rowPressed: { backgroundColor: colors.bgRaised },
  text: { flex: 1, minWidth: 0, gap: 3 },
  lineRow: { flexDirection: 'row', alignItems: 'center', gap: spacing.sm },
  titleLine: { flex: 1, minWidth: 0 },
  name: { fontSize: 15, fontWeight: '700', color: colors.textPrimary },
  harness: { fontSize: 13, color: colors.textSecondary },
  time: { fontSize: 12, color: colors.textSecondary, fontVariant: ['tabular-nums'] },
  starting: { transform: [{ scale: 0.7 }], width: 16, height: 16 },
  statusLine: { flex: 1, minWidth: 0, flexDirection: 'row', alignItems: 'center', gap: 5 },
  secondary: { flexShrink: 1, fontSize: 13, lineHeight: 18, color: colors.textSecondary },
  statusNeedsYou: { fontWeight: '700', color: colors.textPrimary },
  statusWorking: { fontWeight: '700', color: colors.accentText },
  statusDone: { fontWeight: '700', color: colors.statusGreen },
  muted: { color: colors.textMuted },
  amberDot: { width: 6, height: 6, borderRadius: radii.pill, backgroundColor: colors.statusAmber },
  unreadDot: {
    width: 10,
    height: 10,
    borderRadius: radii.pill,
    backgroundColor: colors.accent
  },
  empty: {
    flexGrow: 1,
    alignItems: 'center',
    justifyContent: 'center',
    paddingHorizontal: spacing.xl,
    paddingTop: 28,
    paddingBottom: 96
  },
  emptyTitle: {
    marginTop: 20,
    fontSize: 20,
    fontWeight: '700',
    letterSpacing: -0.2,
    color: colors.textPrimary,
    textAlign: 'center'
  },
  emptyBody: {
    marginTop: 6,
    maxWidth: 300,
    fontSize: 15,
    lineHeight: 21,
    color: colors.textSecondary,
    textAlign: 'center'
  },
  cta: {
    alignItems: 'center',
    justifyContent: 'center',
    minHeight: 46,
    marginTop: 20,
    paddingHorizontal: 24,
    borderRadius: radii.pill,
    backgroundColor: colors.textPrimary
  },
  ctaPressed: { opacity: 0.85 },
  ctaLabel: { fontSize: 16, fontWeight: '600', color: colors.bgBase },
  linkPressed: { opacity: 0.5 }
}))
