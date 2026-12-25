import { useEffect, useState } from 'react'
import { Platform, Pressable, StyleSheet, Text, View } from 'react-native'
import Svg, { Circle, Path } from 'react-native-svg'
import Animated, {
  useAnimatedStyle,
  useSharedValue,
  withSequence,
  withTiming
} from 'react-native-reanimated'
import { useMobileTranslation } from '../../i18n/use-mobile-translation'
import { useReducedMotionEnabled } from '@noop-ui/mobile/platform/use-reduced-motion'
import { colors, radii, spacing } from '@noop-ui/mobile/theme/theme'
import { themedStyleSheet } from '@noop-ui/mobile/theme/themed-styles'
import { useMobileColorScheme } from '../../theme/use-mobile-color-scheme'
import { HOME_EASE_OUT, type HomeTabId } from './home-tabs'

export const HOME_TAB_BAR_HEIGHT = 52

export function MobileHomeTabBar(props: {
  tabs: readonly HomeTabId[]
  active: HomeTabId
  bottomInset: number
  /** Bots that need you; shown on Bots. */
  botsBadge: number
  onSelect: (tab: HomeTabId) => void
}) {
  const t = useMobileTranslation()
  useMobileColorScheme()
  const labels: Record<HomeTabId, string> = {
    bots: t('home.tabs.bots', 'Bots'),
    automations: t('home.tabs.automations', 'Automations'),
    settings: t('common.settings', 'Settings')
  }
  return (
    <View
      style={[styles.bar, { paddingBottom: Math.max(props.bottomInset, spacing.sm) }]}
      // Android has no 'tabbar' role and crashes on mount; iOS keeps its tab-bar trait.
      accessibilityRole={Platform.OS === 'ios' ? 'tabbar' : 'tablist'}
    >
      {props.tabs.map((tab) => (
        <TabButton
          key={tab}
          tab={tab}
          label={labels[tab]}
          selected={tab === props.active}
          badge={tab === 'bots' ? props.botsBadge : 0}
          onPress={() => props.onSelect(tab)}
        />
      ))}
    </View>
  )
}

/** Our hand-drawn bots glyph: a speech bubble with two eyes. */
export function BotsGlyph({
  size,
  tint,
  selected = false
}: {
  size: number
  tint: string
  selected?: boolean
}) {
  return (
    <Svg
      width={size}
      height={size}
      viewBox="0 0 24 24"
      stroke={tint}
      strokeWidth={1.75}
      strokeLinecap="round"
      strokeLinejoin="round"
      fill={selected ? tint : 'none'}
    >
      <Path d="M12 3C5.6 3 2.5 5.8 2.5 11.2c0 2.7.8 4.6 2.6 6.1l-.6 3.1c-.1.5.4.9.9.7l4-1.9c.8.1 1.7.2 2.6.2 6.4 0 9.5-2.8 9.5-8.2S18.4 3 12 3Z" />
      <Path d="M9 10v2.5M15 10v2.5" stroke={selected ? colors.bgBase : tint} strokeWidth={2.3} />
    </Svg>
  )
}

function TabIcon({ tab, selected, tint }: { tab: HomeTabId; selected: boolean; tint: string }) {
  if (tab === 'bots') {
    return <BotsGlyph size={26} tint={tint} selected={selected} />
  }
  const fill = selected ? tint : 'none'
  return (
    <Svg
      width={26}
      height={26}
      viewBox="0 0 24 24"
      stroke={tint}
      strokeWidth={1.75}
      strokeLinecap="round"
      strokeLinejoin="round"
      fill={fill}
    >
      {tab === 'automations' && (
        <Path d="M13.4 2.6 3.9 13c-.5.6-.1 1.4.6 1.4h6.1l-1.1 6.4c-.1.8.8 1.2 1.3.6l9.3-10.5c.5-.5.1-1.3-.6-1.3h-6l1.2-6.4c.1-.8-.8-1.2-1.3-.6Z" />
      )}
      {tab === 'settings' && (
        <>
          <Path d="M3 7.5h9.5m6 0H21M3 16.5h2.5m6 0H21" strokeWidth={selected ? 2.2 : 1.75} />
          <Circle cx={15.5} cy={7.5} r={3} />
          <Circle cx={8.5} cy={16.5} r={3} />
        </>
      )}
    </Svg>
  )
}

function TabButton(props: {
  tab: HomeTabId
  label: string
  selected: boolean
  badge: number
  onPress: () => void
}) {
  useMobileColorScheme()
  const [pressed, setPressed] = useState(false)
  const tint = props.selected ? colors.textPrimary : colors.textMuted
  return (
    <Pressable
      style={styles.tab}
      accessibilityRole="tab"
      accessibilityLabel={props.badge > 0 ? `${props.label}, ${props.badge}` : props.label}
      accessibilityState={{ selected: props.selected }}
      onPressIn={() => setPressed(true)}
      onPressOut={() => setPressed(false)}
      onPress={props.onPress}
    >
      {/* Press feedback on the glyph only, so the label never jitters. */}
      <Animated.View
        style={[
          styles.icon,
          {
            transform: [{ scale: pressed ? 0.88 : 1 }],
            transitionProperty: 'transform',
            transitionDuration: pressed ? 90 : 160,
            transitionTimingFunction: 'ease-out'
          }
        ]}
      >
        <TabIcon tab={props.tab} selected={props.selected} tint={tint} />
        {props.badge > 0 ? <TabBadge count={props.badge} /> : null}
      </Animated.View>
      <Text style={[styles.label, { color: tint }]} numberOfLines={1}>
        {props.label}
      </Text>
    </Pressable>
  )
}

/** Pops in when it first appears, and nudges when the count changes so a new ask is noticed. */
function TabBadge({ count }: { count: number }) {
  useMobileColorScheme()
  const reducedMotion = useReducedMotionEnabled() === true
  const scale = useSharedValue(reducedMotion ? 1 : 0.6)
  const opacity = useSharedValue(reducedMotion ? 1 : 0)

  useEffect(() => {
    if (reducedMotion) {
      return
    }
    opacity.value = withTiming(1, { duration: 140, easing: HOME_EASE_OUT })
    scale.value = withSequence(
      withTiming(1.18, { duration: 140, easing: HOME_EASE_OUT }),
      withTiming(1, { duration: 160, easing: HOME_EASE_OUT })
    )
  }, [count, opacity, reducedMotion, scale])

  const style = useAnimatedStyle(
    () => ({ opacity: opacity.value, transform: [{ scale: scale.value }] }),
    [opacity, scale]
  )
  return (
    <Animated.View style={[styles.badge, style]} pointerEvents="none">
      <Text style={styles.badgeText}>{count > 99 ? '99+' : count}</Text>
    </Animated.View>
  )
}

const styles = themedStyleSheet(() => ({
  bar: {
    flexDirection: 'row',
    paddingTop: 6,
    paddingHorizontal: spacing.xs,
    backgroundColor: colors.bgBase,
    borderTopWidth: StyleSheet.hairlineWidth,
    borderTopColor: colors.borderSubtle
  },
  tab: {
    flex: 1,
    minHeight: 44,
    alignItems: 'center',
    gap: 3,
    paddingTop: 2
  },
  icon: { width: 30, height: 26, alignItems: 'center', justifyContent: 'center' },
  label: { fontSize: 10.5, fontWeight: '500', letterSpacing: 0.1 },
  badge: {
    position: 'absolute',
    top: -4,
    left: 20,
    minWidth: 17,
    height: 17,
    paddingHorizontal: 4,
    borderRadius: radii.pill,
    alignItems: 'center',
    justifyContent: 'center',
    backgroundColor: colors.statusAmber,
    borderWidth: 1.5,
    borderColor: colors.bgBase
  },
  badgeText: { fontSize: 11, fontWeight: '700', color: '#000' }
}))
