import { Fragment, useCallback } from 'react'
import { DetailCardFocusBoundary } from '../components/detail-card-host'
import { Platform, Pressable, StyleSheet, Text, View, type HostInstance } from 'react-native'
import { BotAvatar } from '../bots/BotAvatar'
import type { MobileBot } from '../bots/bots-list-query'
import type { SessionTitleCard } from './tabs/use-session-title-card'
import { StatusDot } from '@noop-ui/mobile/StatusDot'
import { connectionStatusTone } from '../transport/connection/connection-status-tone'
import type { ConnectionState } from '../transport/connection/connection-state'
import { styles } from './mobile-session-styles'
import { useMobileTranslation } from '../i18n/use-mobile-translation'
import { pressedStyle } from '@noop-ui/mobile/theme/theme'
import { useKeyboardPersistingTaps } from '../platform/keyboard-persisting-taps'

/** The session's title and status line. A tap opens a card with the full name, where it lives
 *  and its host, as desktop's tab card does, because a sideways phone cuts the title short. */
export function MobileSessionTitleBlock({
  title,
  connState,
  details,
  meta,
  centered = false,
  bot,
  isBotRoute = false,
  showConnectionRetry,
  onRetry
}: {
  title: string
  connState: ConnectionState
  details: SessionTitleCard
  meta: string
  /** Sits in NavBar's centre slot rather than beside the tabs. */
  centered?: boolean
  /** Opened from All Bots: the bot's avatar and name. The avatar already shows the harness, and
   *  a bot has no workspace, so there is no details card and no status line while connected. */
  bot?: MobileBot
  /** A bot's chat, even while the bot itself is not loaded yet (offline). */
  isBotRoute?: boolean
  showConnectionRetry: boolean
  onRetry: () => void
}): React.JSX.Element {
  const t = useMobileTranslation()
  // Why: opening the card must keep a focused field's keyboard. 'always' because the whole block
  // is one button; 'handled' would let its own text through.
  const titleKeepsKeyboard = useKeyboardPersistingTaps('always')
  const { openerRef } = details
  const attachOpener = useCallback(
    (view: HostInstance | null) => {
      openerRef.current = view
      titleKeepsKeyboard(view)
    },
    [openerRef, titleKeepsKeyboard]
  )
  return (
    <>
      <DetailCardFocusBoundary refs={details.boundaryRefs} index={0} active={details.active} />
      <Fragment key="title">
        <Pressable
          style={({ pressed }) => [
            isBotRoute
              ? centeredStyles.botBlock
              : centered
                ? centeredStyles.block
                : [
                  styles.sessionTitleBlock,
                    details.besideTabs && styles.sessionTitleBlockBesideTabs
                  ],
            pressed && pressedStyle
          ]}
          ref={attachOpener}
          onLayout={details.onAnchorLayout}
          disabled={isBotRoute}
          onPress={details.toggle}
          aria-expanded={isBotRoute ? undefined : details.requestedOpen}
          accessibilityRole={isBotRoute ? undefined : 'button'}
          accessibilityHint={
            isBotRoute
              ? undefined
              : t('session.header.workspaceDetailsHint', 'Shows the full workspace name and where it is')
          }
        >
          {bot ? (
            <BotAvatar harness={bot.harness} palette={bot.palette} name={bot.name} size={40} />
          ) : null}
          <View style={isBotRoute ? centeredStyles.botText : centeredStyles.passThrough}>
          <Text
            ref={details.titleRef}
            onLayout={details.onAnchorLayout}
            onPress={Platform.OS === 'web' && !isBotRoute ? details.toggle : undefined}
            style={[
              styles.sessionTitle,
              centered && !isBotRoute && centeredStyles.title,
              isBotRoute && centeredStyles.botTitle
            ]}
            numberOfLines={1}
          >
            {bot ? bot.name : title}
          </Text>
          {isBotRoute && connState === 'connected' ? null : (
          <Pressable
            style={({ pressed }) => [styles.sessionMetaRow, pressed && pressedStyle]}
            disabled={!showConnectionRetry}
            onPress={onRetry}
            accessibilityRole={showConnectionRetry ? 'button' : undefined}
            accessibilityLabel={
              showConnectionRetry
                ? t('session.header.reconnectToDesktop', 'Reconnect to desktop')
                : undefined
            }
          >
            <StatusDot tone={connectionStatusTone(connState)} />
            <Text style={styles.sessionMetaText} numberOfLines={1}>
              {meta}
            </Text>
          </Pressable>
          )}
          </View>
        </Pressable>
      </Fragment>
      <DetailCardFocusBoundary refs={details.boundaryRefs} index={1} active={details.active} />
    </>
  )
}

const centeredStyles = StyleSheet.create({
  block: {
    maxWidth: '100%',
    alignItems: 'center'
  },
  // NavBar's title size, so the session bar reads like every other screen's.
  title: {
    fontSize: 16
  },
  botBlock: {
    flexShrink: 1,
    flexDirection: 'row',
    alignItems: 'center',
    gap: 10
  },
  botText: { flexShrink: 1, minWidth: 0 },
  // Keeps the title and meta stacked exactly as before when no bot is shown.
  passThrough: { display: 'contents' },
  botTitle: { fontSize: 17, fontWeight: '700' }
})
